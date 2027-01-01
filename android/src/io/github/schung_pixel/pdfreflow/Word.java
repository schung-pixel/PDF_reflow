package io.github.schung_pixel.pdfreflow;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.os.Process;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Word 파일을 PDF로 바꿔 Read에 넣는다. 화면과 변환기는 assets/word, 결과는 '다른 앱에서 받은 파일'과 같은 곳에 둔다.
 * 변환기는 메모리를 많이 써서 따로 뜬 프로세스(:word)에서 돌린다. 여기서 죽어도 Read는 그대로이고, 끝나면 프로세스를 없앤다.
 */
public class Word extends Activity {
    private static final String TAG = "pdfreflow";
    private static final String HOST = "word.appassets.androidplatform.net";
    private static final String[] TYPES = {"application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
    private static boolean started; // 웹뷰 자료 폴더는 프로세스에 한 번만 정할 수 있다.
    private static int live; // 닫히는 화면이 그새 새로 뜬 화면의 프로세스를 없애지 않게 센다.

    private static final class Doc {
        final String id, name, source; // source는 원래 파일의 지문. 같은 파일을 또 바꿔 넣지 않게 한다.

        Doc(String id, String name, String source) {
            this.id = id;
            this.name = name;
            this.source = source;
        }
    }

    // 아래 상태는 화면 스레드에서만 만진다.
    private final ArrayDeque<Doc> waiting = new ArrayDeque<>();
    private Doc current;
    private int copying, made, lost;
    private boolean pageReady, resumed;

    private FrameLayout root;
    private WebView web;
    private File part; // 만드는 중인 PDF
    private OutputStream writing;

    static String[] types() {
        return TYPES.clone();
    }

    /** Word 파일인지. 형식을 알려 주지 않는 곳도 있어 이름도 본다. */
    static boolean accepts(Context context, Uri uri) {
        String type = context.getContentResolver().getType(uri);
        if (TYPES[0].equals(type) || TYPES[1].equals(type)) return true;
        String name = name(context, uri).toLowerCase();
        return name.endsWith(".doc") || name.endsWith(".docx");
    }

    private static String name(Context context, Uri uri) {
        try (Cursor c = context.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException e) {
            Log.e(TAG, "이름 읽기 실패", e);
        }
        return "문서.docx";
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        live++;
        if (!started) {
            started = true;
            WebView.setDataDirectorySuffix("word");
            File[] old = docs().listFiles();
            if (old != null) for (File f : old) f.delete();
            // 저장하다 만 결과
            File[] half = MainActivity.incoming(this).listFiles((d, n) -> n.endsWith(".word"));
            if (half != null) for (File f : half) f.delete();
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        int back = back();
        root = new FrameLayout(this);
        root.setBackgroundColor(back);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        WindowInsetsController bars = getWindow().getInsetsController();
        if (bars != null) bars.setSystemBarsAppearance(dark(back) ? 0 : light, light);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        open();
        take(getIntent());
    }

    private void open() {
        web = new WebView(this);
        web.setBackgroundColor(back());
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setBlockNetworkLoads(true); // 문서는 휴대폰 밖으로 나가지 않는다.
        web.getSettings().setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "Word");
        web.setWebViewClient(new Client());
        isolate();
        root.addView(web);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    // 변환기는 메모리를 나눠 쓰는 작업 흐름이 필요해, 이 주소에만 교차 출처 격리를 켠다. 안 되는 웹뷰에서는 화면이 알린다.
    private void isolate() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return;
        try {
            WebViewCompat.getProfile(web).setCrossOriginIsolatedAllowlist(Collections.singleton("https://" + HOST));
        } catch (RuntimeException e) {
            Log.e(TAG, "격리 설정 실패", e);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (web == null) { // 변환기가 죽은 알림을 둔 채 다른 파일을 열었다. 새로 시작한다.
            root.removeAllViews();
            waiting.clear();
            current = null;
            pageReady = false;
            open();
        }
        take(intent);
    }

    // 받은 주소의 읽기 허락이 살아 있을 때 바로 복사해 둔다.
    private void take(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (intent.getData() != null) uris.add(intent.getData());
        else {
            ClipData clip = intent.getClipData();
            if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) {
                if (clip.getItemAt(i).getUri() != null) uris.add(clip.getItemAt(i).getUri());
            }
        }
        // content 주소만 받는다. file 주소나 이 앱의 주소는 내부 파일을 가리킬 수 있다.
        uris.removeIf(uri -> !"content".equals(uri.getScheme()) || uri.getAuthority() == null
                || uri.getAuthority().startsWith(getPackageName()));
        if (uris.isEmpty()) {
            if (current == null && waiting.isEmpty() && copying == 0) finishAndRemoveTask();
            return;
        }
        copying += uris.size();
        new Thread(() -> {
            for (Uri uri : uris) {
                Doc doc = copyIn(uri);
                runOnUiThread(() -> {
                    copying--;
                    if (doc != null) waiting.add(doc);
                    else lost++;
                    pump();
                });
            }
        }).start();
    }

    private File docs() {
        File dir = new File(getCacheDir(), "word");
        dir.mkdirs();
        return dir;
    }

    private Doc copyIn(Uri uri) {
        String id = String.valueOf(System.nanoTime());
        File to = new File(docs(), id);
        try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(to)) {
            MessageDigest sum = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) {
                out.write(buf, 0, n);
                sum.update(buf, 0, n);
            }
            return new Doc(id, name(this, uri), Base64.encodeToString(sum.digest(), Base64.NO_WRAP));
        } catch (IOException | RuntimeException | NoSuchAlgorithmException e) {
            Log.e(TAG, "Word 파일 받기 실패", e);
            to.delete();
            return null;
        }
    }

    // 다음 문서를 화면에 넘긴다. 남은 것이 없으면 Read를 연다.
    private void pump() {
        if (!pageReady || current != null || web == null) return;
        current = waiting.poll();
        if (current != null) {
            try {
                JSONObject job = new JSONObject().put("id", current.id).put("name", current.name)
                        .put("ext", current.name.toLowerCase().endsWith(".doc") ? "doc" : "docx")
                        .put("source", current.source).put("count", waiting.size() + copying + 1);
                web.evaluateJavascript("window.convert(" + job + ")", null);
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
        } else if (copying == 0) {
            if (made == 0 && lost > 0) {
                lost = 0;
                web.evaluateJavascript("window.unreadable()", null);
            } else {
                if (lost > 0) Toast.makeText(this, "가져오지 못한 파일이 있습니다.", Toast.LENGTH_LONG).show();
                leave();
            }
        }
    }

    // 만든 것이 있으면 Read를 연다. 다른 앱을 보는 중에는 앞으로 나설 수 없어 알리기만 한다.
    private void leave() {
        if (made > 0 && resumed) {
            startActivity(new Intent(this, MainActivity.class).setAction(MainActivity.ADDED).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } else if (made > 0) {
            sendBroadcast(new Intent(MainActivity.ADDED).setPackage(getPackageName())); // Read가 이미 앞에 있을 수 있다.
            Toast.makeText(this, "PDF로 바꿨습니다. Read에서 볼 수 있습니다.", Toast.LENGTH_LONG).show();
        }
        finishAndRemoveTask(); // 바로 닫아 변환기가 잡은 메모리를 돌려준다.
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    // 뒤로 가기는 화면의 취소·닫기 버튼과 같다.
    @Override
    public void onBackPressed() {
        if (web != null && pageReady) web.evaluateJavascript("document.getElementById('w-close').click()", null);
        else cancel();
    }

    private void cancel() {
        waiting.clear();
        File[] copies = docs().listFiles();
        if (copies != null) for (File f : copies) f.delete(); // 취소한 문서의 복사본을 남기지 않는다.
        leave();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (web != null) web.destroy();
        // 변환기가 잡은 메모리를 한꺼번에 돌려준다.
        if (--live == 0 && isFinishing()) Process.killProcess(Process.myPid());
    }

    private int back() {
        // Read 화면의 바탕색(MainActivity가 적어 둔다).
        return getSharedPreferences("MainActivity", MODE_PRIVATE).getInt("back",
                (getResources().getConfiguration().uiMode & 0x30) == 0x20 ? 0xFF0B0B0B : 0xFFF4F4F1);
    }

    private static boolean dark(int color) {
        return ((color >> 16) & 255) * 299 + ((color >> 8) & 255) * 587 + (color & 255) * 114 < 128000;
    }

    private class Bridge {
        @JavascriptInterface
        public String theme() {
            return String.format("#%06X", back() & 0xFFFFFF);
        }

        @JavascriptInterface
        public void ready() {
            runOnUiThread(() -> {
                pageReady = true;
                pump();
            });
        }

        @JavascriptInterface
        public void begin() throws IOException {
            if (writing != null) writing.close();
            if (part != null) part.delete();
            part = new File(MainActivity.incoming(Word.this), System.nanoTime() + ".word");
            writing = new FileOutputStream(part);
        }

        @JavascriptInterface
        public void chunk(String base64) throws IOException {
            writing.write(Base64.decode(base64, Base64.DEFAULT));
        }

        // 다 썼으면 이름을 붙여 Read가 가져가게 한다. 저장하지 못했으면 false.
        @JavascriptInterface
        public boolean end(String source, String sum) {
            File file = part;
            String id = file.getName().replace(".word", "");
            File dir = file.getParentFile();
            try {
                writing.close();
                String name = source.replaceAll("(?i)\\.docx?$", "") + ".pdf";
                Files.write(new File(dir, id + ".name").toPath(), name.getBytes(StandardCharsets.UTF_8));
                Files.write(new File(dir, id + ".source").toPath(), sum.getBytes(StandardCharsets.UTF_8));
                if (!file.renameTo(new File(dir, id))) throw new IOException("이름 바꾸기 실패");
            } catch (IOException e) {
                Log.e(TAG, "결과 저장 실패", e);
                for (String tail : new String[]{".word", ".name", ".source"}) new File(dir, id + tail).delete();
                return false;
            } finally {
                writing = null;
                part = null;
            }
            runOnUiThread(() -> {
                if (current == null) return;
                made++;
                drop();
            });
            return true;
        }

        @JavascriptInterface
        public void skip() {
            runOnUiThread(() -> {
                if (current == null) leave(); // 바꿀 수 없다는 알림을 닫았다.
                else drop();
            });
        }

        @JavascriptInterface
        public void cancel() {
            runOnUiThread(Word.this::cancel);
        }
    }

    private void drop() {
        new File(docs(), current.id).delete();
        current = null;
        pump();
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if ("blob".equals(url.getScheme()) || "data".equals(url.getScheme())) return null;
            String path = url.getPath();
            if (!HOST.equals(url.getHost()) || path == null || path.contains("..")) return missing();
            try {
                InputStream in;
                if (path.matches("/font/NotoS(ans|erif)CJK-Regular\\.ttc")) in = new FileInputStream("/system/fonts/" + path.substring(6));
                else if (path.matches("/doc/\\d+")) in = new FileInputStream(new File(docs(), path.substring(5)));
                else if (path.startsWith("/css/") || path.startsWith("/vendor/")) in = getAssets().open("web" + path);
                else in = getAssets().open("word" + path);
                return reply(200, "OK", MainActivity.type(path), in);
            } catch (IOException e) {
                return missing();
            }
        }

        private WebResourceResponse missing() {
            return reply(404, "Not Found", "text/plain", new ByteArrayInputStream(new byte[0]));
        }

        private WebResourceResponse reply(int status, String reason, String type, InputStream in) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Document-Isolation-Policy", "isolate-and-require-corp");
            headers.put("Cross-Origin-Resource-Policy", "same-origin");
            headers.put("Content-Security-Policy", "default-src 'self' blob: data:; script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'");
            return new WebResourceResponse(type, null, status, reason, headers, in);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost());
        }

        // 문서가 커서 변환기가 죽으면 화면을 직접 그려 알린다.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            root.removeView(web);
            web.destroy();
            web = null;
            LinearLayout box = new LinearLayout(Word.this);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(64, 128, 64, 64);
            int ink = dark(back()) ? 0xFFF2F2EF : 0xFF161616;
            TextView text = new TextView(Word.this);
            text.setTextSize(17);
            text.setTextColor(ink);
            text.setText("바꾸지 못했습니다. 문서가 너무 크거나 메모리가 부족합니다.\n다른 앱을 닫고 파일을 다시 열어 주세요.");
            Button close = new Button(Word.this);
            close.setText("닫기");
            close.setOnClickListener(v -> cancel());
            box.addView(text);
            box.addView(close);
            root.addView(box);
            return true;
        }
    }
}
