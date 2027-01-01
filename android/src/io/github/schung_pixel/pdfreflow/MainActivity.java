package io.github.schung_pixel.pdfreflow;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.IntentFilter;
import android.os.Build;
import android.view.WindowManager;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.MotionEvent;
import android.view.InputDevice;
import android.os.SystemClock;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.graphics.Bitmap;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.widget.TextClock;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 웹앱(assets/web)을 그대로 보여주고, 파일을 주고받는 일과 드라이브 백업의 통신(Drive)만 안드로이드가 맡는다. */
public class MainActivity extends Activity {
    private static final String TAG = "pdfreflow";
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK = 1, SAVE = 2;
    private static final String CHOSEN = "io.github.schung_pixel.pdfreflow.CHOSEN";
    static final String ADDED = "io.github.schung_pixel.pdfreflow.ADDED"; // Word·HWP 파일 바꾸기(Convert.java)가 PDF를 만들어 넣었다.

    private FrameLayout root;
    private WebView web;
    private Drive drive;
    private ValueCallback<Uri[]> picking;
    private boolean adding; // 파일을 고르는 것이 문서 추가인지(백업에서 복원이 아니라)
    private OutputStream writing;
    private File exportFile;
    private boolean reading;
    // 읽는 본문에서는 상태 표시줄을 숨기고 그 자리에 시각과 장 이름을 직접 적는다. 이름이 비면 원래 표시줄을 둔다.
    private String heading = "", wanted = ""; // wanted는 웹앱이 적어 달라고 한 이름. 화면 분할에서는 적지 않는다.
    private FrameLayout header;
    private TextClock clock;
    private TextView chapter;
    private boolean restored, crashed; // 시스템이 내렸다가 다시 만든 것인지, 화면이 죽어 다시 여는 것인지.
    private boolean touching, wantLift; // 손가락이 화면에 있는지, 떼면 웹앱에 알릴지
    private volatile boolean volumeKeys; // 읽는 동안 볼륨키를 웹앱이 쓴다(화면 밝기나 쪽 넘김).
    private volatile boolean ownMenu; // 본문을 누른 뒤에는 휴대폰의 선택 메뉴를 비우고 앱의 팝업만 띄운다.

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(chosen, new IntentFilter(CHOSEN), Context.RECEIVER_NOT_EXPORTED);
            registerReceiver(added, new IntentFilter(ADDED), Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(chosen, new IntentFilter(CHOSEN));
            registerReceiver(added, new IntentFilter(ADDED));
        }
        // 저장 위치를 고르는 사이에 화면이 내려갔다 다시 만들어지면 저장할 파일을 이어받는다.
        if (saved != null && saved.getString("export") != null) exportFile = new File(saved.getString("export"));
        restored = saved != null && saved.getBoolean("again");
        if (saved == null) clearExports(60 * 60 * 1000); // 보내기에 쓴 임시 파일. 받는 앱이 읽고 있을 수 있어 새것은 둔다.
        if (saved == null) Drive.clear(this); // 주고받다 만 파일
        drive = new Drive(this, js -> { if (!isDestroyed() && !crashed) web.evaluateJavascript(js, null); });
        // Android 14까지는 앱이 직접 나서지 않으면, 표시줄을 숨길 때 카메라 구멍 줄이 검게 잘린다.
        if (Build.VERSION.SDK_INT < 35) {
            WindowManager.LayoutParams window = getWindow().getAttributes();
            window.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            getWindow().setAttributes(window);
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        }
        root = new FrameLayout(this);
        // 상태 표시줄, 내비게이션 바, 키보드에 화면이 가리지 않게 비운다.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            // 표시줄을 숨겨도 그만큼은 비워 두어, 글이 다시 나뉘지 않고 카메라 구멍이 없는 화면에도 자리가 있다.
            int top = heading.isEmpty() ? i.top : Math.max(i.top, insets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars()).top);
            v.setPadding(i.left, top, i.right, i.bottom);
            if (!heading.isEmpty()) place(insets.getDisplayCutout(), i.left, top, i.right);
            return WindowInsets.CONSUMED;
        });
        root.setClipToPadding(false); // 시각과 장 이름은 비운 자리에 그린다.
        header = new FrameLayout(this);
        header.setVisibility(View.GONE);
        clock = new TextClock(this);
        clock.setFormat12Hour("h:mm");
        clock.setFormat24Hour("HH:mm");
        chapter = new TextView(this);
        chapter.setEllipsize(TextUtils.TruncateAt.END);
        for (TextView view : new TextView[] { clock, chapter }) {
            view.setSingleLine();
            view.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 12); // 표시줄 높이는 정해져 있어 글자 크기 설정을 따르지 않는다.
            view.setIncludeFontPadding(false);
            header.addView(view);
        }
        // 시험용 빌드에서만 Mac의 개발자 도구를 붙일 수 있다.
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this) {
            @Override
            public ActionMode startActionMode(ActionMode.Callback callback, int type) {
                return super.startActionMode(quiet(callback), type);
            }
        };
        // 지난번에 본 화면 색으로 시작해, 웹앱이 그려지기 전에 흰 화면이 번쩍이지 않게 한다.
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int back = getPreferences(MODE_PRIVATE).getInt("back", night ? 0xFF0B0B0B : 0xFFF4F4F1);
        web.setBackgroundColor(back);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setBlockNetworkLoads(true); // 인터넷 권한은 Drive만 쓴다. 웹 화면은 밖과 통신하지 못한다.
        s.setTextZoom(100); // 글자 크기는 앱의 보기 설정으로 정한다.
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chooser());
        root.addView(web);
        root.addView(header, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 0));
        setContentView(root);
        paint(back, dark(back));
        boolean fromHistory = (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (saved == null && !fromHistory) take(getIntent());
        web.loadUrl("https://" + HOST + "/index.html");
    }

    // 선택 손잡이는 그대로 두고 메뉴 항목만 비운다. 항목이 없으면 메뉴가 뜨지 않는다.
    private ActionMode.Callback quiet(ActionMode.Callback callback) {
        return new ActionMode.Callback2() {
            @Override
            public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                boolean made = callback.onCreateActionMode(mode, menu);
                if (ownMenu) menu.clear();
                return made;
            }

            @Override
            public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                boolean changed = callback.onPrepareActionMode(mode, menu);
                if (ownMenu) menu.clear();
                return changed || ownMenu;
            }

            @Override
            public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                return callback.onActionItemClicked(mode, item);
            }

            @Override
            public void onDestroyActionMode(ActionMode mode) {
                callback.onDestroyActionMode(mode);
            }

            @Override
            public void onGetContentRect(ActionMode mode, View view, Rect out) {
                if (callback instanceof ActionMode.Callback2) ((ActionMode.Callback2) callback).onGetContentRect(mode, view, out);
                else super.onGetContentRect(mode, view, out);
            }
        };
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (exportFile != null) state.putString("export", exportFile.getPath());
        state.putBoolean("again", !crashed); // 화면이 죽어 다시 여는 때에는 읽던 문서를 열지 않는다.
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        take(intent);
    }

    // ── 다른 앱에서 받은 PDF: 캐시에 복사해 두면 웹앱이 가져가 저장한다 ──
    static File incoming(Context context) {
        File dir = new File(context.getCacheDir(), "incoming");
        dir.mkdirs();
        return dir;
    }

    private void take(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) uris.add(intent.getData());
        else if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ClipData clip = intent.getClipData();
            if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) {
                if (clip.getItemAt(i).getUri() != null) uris.add(clip.getItemAt(i).getUri());
            }
        }
        if (ADDED.equals(action)) web.evaluateJavascript("window.pdfIncoming?.()", null);
        if (uris.isEmpty()) return;
        new Thread(() -> {
            for (Uri uri : uris) copyIn(uri);
            runOnUiThread(() -> web.evaluateJavascript("window.pdfIncoming?.()", null));
        }).start();
    }

    private void copyIn(Uri uri) {
        // content 주소만 받는다. file 주소는 이 앱의 내부 파일을 가리킬 수 있다.
        // 다른 앱이 보낸 주소에는 authority가 없을 수도 있다.
        String authority = uri.getAuthority();
        if (!"content".equals(uri.getScheme()) || authority == null || authority.startsWith(getPackageName())) return;
        String id = String.valueOf(System.nanoTime());
        File part = new File(incoming(this), id + ".part");
        try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(part)) {
            copy(in, out);
            String name = "문서.pdf";
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
            }
            Files.write(new File(incoming(this), id + ".name").toPath(), name.getBytes(StandardCharsets.UTF_8));
            part.renameTo(new File(incoming(this), id));
        } catch (IOException | RuntimeException e) {
            Log.e(TAG, "받기 실패", e);
            part.delete();
            toast("PDF를 받지 못했습니다.");
        }
    }

    static String mime(String name) {
        String lower = name.toLowerCase();
        return lower.endsWith(".txt") ? "text/plain" : lower.endsWith(".epub") ? "application/epub+zip"
                : lower.endsWith(".rbak") ? "application/octet-stream" : "application/pdf";
    }

    static String type(String path) {
        String ext = path.substring(path.lastIndexOf('.') + 1);
        switch (ext) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": case "webmanifest": return "application/json";
            case "wasm": return "application/wasm";
            case "png": return "image/png";
            case "jpg": return "image/jpeg";
            case "svg": return "image/svg+xml";
            case "woff": return "font/woff";
            case "woff2": return "font/woff2";
            default: return "application/octet-stream";
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[1 << 16];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_SHORT).show());
    }

    private static boolean dark(int color) {
        return Color.red(color) * 299 + Color.green(color) * 587 + Color.blue(color) * 114 < 128000;
    }

    private void paint(int color, boolean dark) {
        root.setBackgroundColor(color);
        int sub = dark ? 0xFFB5B5AF : 0xFF5C5C57; // css/app.css의 --sub
        clock.setTextColor(sub);
        chapter.setTextColor(sub);
        WindowInsetsController c = getWindow().getInsetsController();
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        if (c != null) c.setSystemBarsAppearance(dark ? 0 : light, light);
    }

    // 시각은 왼쪽, 장 이름은 오른쪽에 둔다. 카메라 구멍은 비켜 간다.
    private void place(DisplayCutout cutout, int left, int top, int right) {
        int width = getWindowManager().getCurrentWindowMetrics().getBounds().width() - left - right;
        int pad = dp(28), gap = dp(10);
        int start = pad, end = width - pad, from = width / 2;
        Rect hole = cutout == null ? null : cutout.getBoundingRectTop();
        if (hole != null && !hole.isEmpty()) {
            int a = hole.left - left, b = hole.right - left, mid = (a + b) / 2;
            if (mid < width * 3 / 10) start = Math.max(start, b + gap);
            else if (mid > width * 7 / 10) end = Math.min(end, a - gap);
            else from = b + gap;
        }
        from = Math.max(from, start + dp(48));
        FrameLayout.LayoutParams bar = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, top);
        bar.topMargin = -top;
        header.setLayoutParams(bar);
        FrameLayout.LayoutParams time = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.LEFT | Gravity.CENTER_VERTICAL);
        time.leftMargin = start;
        clock.setLayoutParams(time);
        FrameLayout.LayoutParams name = new FrameLayout.LayoutParams(Math.max(0, end - from), FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.LEFT | Gravity.CENTER_VERTICAL);
        name.leftMargin = from;
        chapter.setGravity(Gravity.RIGHT);
        chapter.setLayoutParams(name);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // 화면 분할이나 작은 창에서는 표시줄을 숨길 수 없어, 겹치지 않게 적지 않는다.
    @Override
    public void onMultiWindowModeChanged(boolean in, Configuration config) {
        super.onMultiWindowModeChanged(in, config);
        head(wanted);
    }

    private void head(String text) {
        wanted = text;
        String name = isInMultiWindowMode() ? "" : text;
        if (name.equals(heading)) return;
        boolean moved = name.isEmpty() != heading.isEmpty();
        heading = name;
        chapter.setText(name);
        header.setVisibility(name.isEmpty() ? View.GONE : View.VISIBLE);
        if (!moved) return;
        bars();
        root.requestApplyInsets();
    }

    // 읽는 동안에는 내비게이션 바를 숨긴다. 상태 표시줄은 시각과 장 이름을 직접 적을 때만 숨긴다. 가장자리를 밀면 잠깐 나온다.
    private void bars() {
        WindowInsetsController c = getWindow().getInsetsController();
        if (c == null) return;
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (reading) c.hide(WindowInsets.Type.navigationBars());
        else c.show(WindowInsets.Type.navigationBars());
        if (heading.isEmpty()) c.show(WindowInsets.Type.statusBars());
        else c.hide(WindowInsets.Type.statusBars());
    }

    // 다른 화면에 있는 사이에 Word·HWP 파일 바꾸기가 끝났을 수 있다.
    @Override
    protected void onResume() {
        super.onResume();
        web.evaluateJavascript("window.pdfIncoming?.()", null);
    }

    // 다른 앱의 창(파일 고르기 따위)에 다녀오면 다시 숨긴다.
    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && reading) bars();
    }

    // 길게 누른 손가락을 떼는 때를 웹앱에 알려 준다(js/press.js). 화면 쪽 터치는 낱말이 선택될 때 끊긴다.
    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) touching = true;
        boolean done = super.dispatchTouchEvent(event);
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            touching = false;
            if (wantLift) lifted();
        }
        return done;
    }

    private void lifted() {
        wantLift = false;
        web.post(() -> web.evaluateJavascript("window.pdfLifted?.()", null));
    }

    // 볼륨키로 밝기 조절: 웹앱이 켜 둔 동안에만 가로챈다. 길게 누르면 반복해서 온다.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (volumeKeys && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                web.evaluateJavascript("window.pdfVolume?.(" + (key == KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1) + ")", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        // 열린 창 닫기, 목록으로 돌아가기는 웹앱이 판단한다. 할 일이 없으면 앱을 뒤로 보낸다.
        web.evaluateJavascript("window.pdfBack ? window.pdfBack() : false", done -> {
            if (!"true".equals(done)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK && picking != null) {
            // Word·HWP 파일은 웹앱에 주지 않고 PDF로 바꾸는 화면에 넘긴다.
            Class<?> convert = !adding || uri == null ? null
                    : Word.accepts(this, uri) ? Word.class : Hwp.accepts(this, uri) ? Hwp.class : null;
            if (convert != null) startActivity(new Intent(this, convert).setAction(Intent.ACTION_VIEW).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            picking.onReceiveValue(uri == null || convert != null ? null : new Uri[]{uri});
            picking = null;
        } else if (request == Drive.AUTH) {
            drive.answered(result, data);
        } else if (request == SAVE && uri == null) {
            clearExports(0); // 저장 창을 그냥 닫았다.
        } else if (request == SAVE) {
            File from = exportFile;
            if (from == null || !from.isFile()) {
                discard(uri, false);
                return;
            }
            new Thread(() -> {
                boolean opened = false;
                try (InputStream in = new FileInputStream(from); OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    opened = true;
                    copy(in, out);
                    from.delete();
                    toast("저장했습니다.");
                    saved();
                } catch (IOException | RuntimeException e) {
                    Log.e(TAG, "저장 실패", e);
                    discard(uri, opened);
                }
            }).start();
        }
    }

    // 내용을 채우지 못한 파일은 남기지 않는다. 원래 있던 파일을 골랐고 아직 손대지 않았으면 그대로 둔다.
    private void discard(Uri uri, boolean touched) {
        try (ParcelFileDescriptor file = touched ? null : getContentResolver().openFileDescriptor(uri, "r")) {
            if (file == null || file.getStatSize() == 0) DocumentsContract.deleteDocument(getContentResolver(), uri);
        } catch (IOException | RuntimeException e) {
            Log.e(TAG, "빈 파일 지우기 실패", e);
        }
        toast("저장하지 못했습니다. 다시 내보내 주세요.");
    }

    private File exports() {
        File dir = new File(getCacheDir(), "export");
        dir.mkdirs();
        return dir;
    }

    private void clearExports(long older) {
        File[] files = exports().listFiles();
        if (files == null) return;
        long now = System.currentTimeMillis();
        for (File f : files) if (now - f.lastModified() >= older) f.delete();
    }

    // 파일 이름은 255바이트를 넘지 못한다. 한글은 글자당 3바이트라 제목이 길면 줄인다. 끝의 '_주석'과 확장자는 둔다.
    static String fit(String name) {
        Matcher m = Pattern.compile("(_주석)?\\.[A-Za-z0-9]{1,8}$").matcher(name);
        String tail = m.find() ? m.group() : "";
        String stem = name.substring(0, name.length() - tail.length());
        while (!stem.isEmpty() && (stem + tail).getBytes(StandardCharsets.UTF_8).length > 200) {
            stem = stem.substring(0, stem.offsetByCodePoints(stem.length(), -1));
        }
        return stem + tail;
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(chosen);
        unregisterReceiver(added);
        drive.close();
        super.onDestroy();
    }

    // 내보낸 파일이 실제로 저장됐거나 받을 앱이 골라졌다.
    private void saved() {
        runOnUiThread(() -> web.evaluateJavascript("window.pdfSaved?.()", null));
    }

    private final BroadcastReceiver chosen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            saved();
        }
    };

    // 뒤에서 Word·HWP 파일 바꾸기가 끝났다(Convert.java). 가져올 것이 없으면 아무 일도 없다.
    private final BroadcastReceiver added = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            web.evaluateJavascript("window.pdfIncoming?.()", null);
        }
    };

    private class Chooser extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            // 형식을 정하지 않은 입력(백업에서 복원)은 모든 파일을 보인다.
            adding = String.join("", params.getAcceptTypes()).contains("pdf");
            if (adding) {
                List<String> types = new ArrayList<>(Arrays.asList("application/pdf", "application/epub+zip"));
                types.addAll(Arrays.asList(Word.types()));
                types.addAll(Arrays.asList(Hwp.types()));
                i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            }
            startActivityForResult(i, PICK);
            return true;
        }
    }

    private class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            head(""); // 화면을 새로 열면 읽던 문서의 이름을 치운다.
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if ("blob".equals(url.getScheme()) || "data".equals(url.getScheme())) return null;
            String path = url.getPath();
            if (!HOST.equals(url.getHost()) || path == null || path.contains("..")) return missing();
            try {
                InputStream in = path.startsWith("/incoming/")
                        ? new FileInputStream(new File(incoming(MainActivity.this), path.substring("/incoming/".length())))
                        : path.startsWith("/drive/") ? new FileInputStream(new File(Drive.dir(MainActivity.this), path.substring("/drive/".length())))
                        : getAssets().open("web" + path);
                return new WebResourceResponse(type(path), null, in);
            } catch (IOException e) {
                return missing();
            }
        }

        private WebResourceResponse missing() {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost()); // 앱 밖 주소로는 옮겨 가지 않는다.
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // 메모리가 모자라 화면이 죽으면 앱을 끄지 않고 다시 연다.
            crashed = true;
            toast("메모리가 부족해 화면을 다시 열었습니다.");
            root.removeView(web);
            web.destroy();
            recreate();
            return true;
        }
    }

    // 홈 화면 아이콘: AndroidManifest.xml의 activity-alias 하나만 켠다. 처음 것은 brush_r.
    private static final List<String> ICONS = Arrays.asList("cut_book", "drawn_book", "brush_r", "lines", "bookmark", "highlight_r", "marker_r", "marker_book");

    private ComponentName iconAlias(String key) {
        return new ComponentName(this, getPackageName() + ".Icon_" + key);
    }

    private class Bridge {
        @JavascriptInterface
        public String icon() {
            for (String key : ICONS) {
                if (getPackageManager().getComponentEnabledSetting(iconAlias(key)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) return key;
            }
            return "brush_r";
        }

        @JavascriptInterface
        public void setIcon(String chosen) {
            if (!ICONS.contains(chosen)) return;
            PackageManager pm = getPackageManager();
            // 새 것을 먼저 켠다. 아이콘이 하나도 없는 순간이 생기지 않게 한다.
            pm.setComponentEnabledSetting(iconAlias(chosen), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (String key : ICONS) {
                if (!key.equals(chosen)) pm.setComponentEnabledSetting(iconAlias(key), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
        }

        @JavascriptInterface
        public String incoming() {
            JSONArray list = new JSONArray();
            File[] files = MainActivity.incoming(MainActivity.this).listFiles((d, n) -> n.matches("\\d+"));
            if (files == null) return "[]";
            Arrays.sort(files);
            for (File f : files) {
                try {
                    String name = new String(Files.readAllBytes(new File(f.getPath() + ".name").toPath()), StandardCharsets.UTF_8);
                    JSONObject one = new JSONObject().put("id", f.getName()).put("name", name);
                    File source = new File(f.getPath() + ".source"); // Word 파일에서 바꾼 것
                    if (source.exists()) one.put("source", new String(Files.readAllBytes(source.toPath()), StandardCharsets.UTF_8));
                    list.put(one);
                } catch (Exception e) {
                    Log.e(TAG, "목록 실패", e);
                }
            }
            return list.toString();
        }

        @JavascriptInterface
        public void done(String id) {
            if (!id.matches("\\d+")) return;
            new File(MainActivity.incoming(MainActivity.this), id).delete();
            new File(MainActivity.incoming(MainActivity.this), id + ".name").delete();
            new File(MainActivity.incoming(MainActivity.this), id + ".source").delete();
            new File(MainActivity.incoming(MainActivity.this), id + ".try").delete();
        }

        // 받은 파일을 넣기 시작한 횟수를 하나 올려 돌려준다. 넣다가 앱이 죽으면 남아 있다.
        @JavascriptInterface
        public int attempt(String id) {
            if (!id.matches("\\d+")) return 0;
            File count = new File(MainActivity.incoming(MainActivity.this), id + ".try");
            int n = (int) count.length() + 1;
            try (OutputStream out = new FileOutputStream(count, true)) {
                out.write('.');
            } catch (IOException e) {
                Log.e(TAG, "횟수 저장 실패", e);
            }
            return n;
        }

        // 저장 공간이 없어 못 넣은 것은 앱이 죽은 것이 아니므로 횟수를 지운다.
        @JavascriptInterface
        public void untry(String id) {
            if (id.matches("\\d+")) new File(MainActivity.incoming(MainActivity.this), id + ".try").delete();
        }

        // 시스템이 앱을 내렸다가 다시 만든 것인지. 한 번만 참이다.
        @JavascriptInterface
        public boolean restored() {
            boolean was = restored;
            restored = false;
            return was;
        }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        // 이 앱 화면의 밝기(0~1). 음수면 폰 설정을 따른다. 폰의 설정값은 바꾸지 않아 권한이 필요 없다.
        @JavascriptInterface
        public void brightness(double value) {
            runOnUiThread(() -> {
                WindowManager.LayoutParams p = getWindow().getAttributes();
                p.screenBrightness = value < 0 ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE : (float) Math.min(1, value);
                getWindow().setAttributes(p);
            });
        }

        // 지금 폰에 설정된 밝기(0~1). 앱에서 처음 조절할 때 출발점으로 쓴다.
        @JavascriptInterface
        public double systemBrightness() {
            return Math.min(1, Settings.System.getInt(getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128) / 255.0);
        }

        // 길게 누른 손가락을 떼면 window.pdfLifted를 부른다.
        @JavascriptInterface
        public void lift() {
            runOnUiThread(() -> {
                if (touching) wantLift = true;
                else lifted();
            });
        }

        // 웹앱의 그 자리를 한 번 누른 것처럼 한다. 앱이 넓힌 선택에 손잡이를 다시 띄우는 데 쓴다.
        @JavascriptInterface
        public void tap(double x, double y) {
            runOnUiThread(() -> {
                if (touching) return;
                long now = SystemClock.uptimeMillis();
                touch(now, MotionEvent.ACTION_DOWN, (float) x, (float) y);
                web.postDelayed(() -> touch(now, MotionEvent.ACTION_UP, (float) x, (float) y), 40);
            });
        }

        private void touch(long down, int action, float x, float y) {
            MotionEvent event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0);
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            web.dispatchTouchEvent(event);
            event.recycle();
        }

        @JavascriptInterface
        public void ownMenu(boolean on) {
            ownMenu = on;
        }

        @JavascriptInterface
        public void volumeKeys(boolean on) {
            volumeKeys = on;
        }

        @JavascriptInterface
        public void reading(boolean on) {
            runOnUiThread(() -> { reading = on; bars(); });
        }

        @JavascriptInterface
        public void header(String name) {
            runOnUiThread(() -> head(name == null ? "" : name));
        }

        @JavascriptInterface
        public void landscape(boolean on) {
            runOnUiThread(() -> setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED));
        }

        @JavascriptInterface
        public void portrait() {
            runOnUiThread(() -> setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT));
        }

        @JavascriptInterface
        public void theme(int r, int g, int b) {
            int color = Color.rgb(r, g, b);
            getPreferences(MODE_PRIVATE).edit().putInt("back", color).apply();
            runOnUiThread(() -> paint(color, dark(color)));
        }

        // ── 구글 드라이브 백업(js/drive.js). 결과는 window.pdfDrive로 돌려준다. ──
        @JavascriptInterface
        public void driveCall(int id, String op, String args) {
            drive.call(id, op, args);
        }

        @JavascriptInterface
        public void driveBegin() throws IOException {
            drive.begin();
        }

        @JavascriptInterface
        public void driveChunk(String base64) throws IOException {
            drive.chunk(base64);
        }

        @JavascriptInterface
        public String driveNetwork() {
            return drive.network();
        }

        // ── 내보내기: 웹앱이 만든 PDF를 조각으로 받아 저장하거나 공유한다 ──
        @JavascriptInterface
        public void exportBegin(String name) throws IOException {
            if (writing != null) writing.close(); // 넘기다 만 것
            clearExports(0);
            exportFile = new File(exports(), fit(name.replaceAll("[/\\\\:\\x00-\\x1f]", "_")));
            writing = new FileOutputStream(exportFile);
        }

        @JavascriptInterface
        public void exportChunk(String base64) throws IOException {
            writing.write(Base64.decode(base64, Base64.DEFAULT));
        }

        @JavascriptInterface
        public void exportEnd(boolean share) throws IOException {
            writing.close();
            runOnUiThread(() -> {
                if (share) {
                    Uri uri = new Uri.Builder().scheme("content").authority(getPackageName() + ".export").appendPath(exportFile.getName()).build();
                    Intent send = new Intent(Intent.ACTION_SEND).setType(mime(exportFile.getName()))
                            .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    send.setClipData(ClipData.newRawUri(null, uri));
                    PendingIntent picked = PendingIntent.getBroadcast(MainActivity.this, 0, new Intent(CHOSEN).setPackage(getPackageName()),
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                    // 받을 앱 목록에 이 앱 자신은 넣지 않는다.
                    startActivity(Intent.createChooser(send, null, picked.getIntentSender())
                            .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[]{new ComponentName(MainActivity.this, MainActivity.class)}));
                } else {
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(mime(exportFile.getName())).putExtra(Intent.EXTRA_TITLE, exportFile.getName()), SAVE);
                }
            });
        }
    }
}
