package io.github.schung_pixel.pdfreflow;

import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Collections;
import java.util.Map;

/** Word 파일을 PDF로 바꾼다(LibreOffice WASM). 화면과 변환기는 assets/word, 공통 부분은 Convert.java. */
public class Word extends Convert {
    private static final String[] TYPES = {"application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"};

    private File part; // 만드는 중인 PDF
    private OutputStream writing;

    static String[] types() {
        return TYPES.clone();
    }

    /** Word 파일인지. 형식을 알려 주지 않는 곳도 있어 이름도 본다. */
    static boolean accepts(Context context, Uri uri) {
        String type = context.getContentResolver().getType(uri);
        if (TYPES[0].equals(type) || TYPES[1].equals(type)) return true;
        String name = name(context, uri, "").toLowerCase();
        return name.endsWith(".doc") || name.endsWith(".docx");
    }

    @Override
    String kind() {
        return "word";
    }

    @Override
    String bridgeName() {
        return "Word";
    }

    @Override
    Bridge bridge() {
        return new Writer();
    }

    @Override
    String unnamed() {
        return "문서.docx";
    }

    @Override
    String extension() {
        return "(?i)\\.docx?$";
    }

    @Override
    void describe(JSONObject job, Doc doc) throws JSONException {
        job.put("ext", doc.name.toLowerCase().endsWith(".doc") ? "doc" : "docx");
    }

    // 변환기는 메모리를 나눠 쓰는 작업 흐름이 필요해, 이 주소에만 교차 출처 격리를 켠다. 안 되는 웹뷰에서는 화면이 알린다.
    @Override
    void prepare(WebView view) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return;
        try {
            WebViewCompat.getProfile(view).setCrossOriginIsolatedAllowlist(
                    Collections.singleton("https://word.appassets.androidplatform.net"));
        } catch (RuntimeException e) {
            Log.e(TAG, "격리 설정 실패", e);
        }
    }

    @Override
    void headers(Map<String, String> headers) {
        headers.put("Document-Isolation-Policy", "isolate-and-require-corp");
        headers.put("Cross-Origin-Resource-Policy", "same-origin");
        headers.put("Content-Security-Policy", "default-src 'self' blob: data:; script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'");
    }

    @Override
    InputStream open(String path) throws IOException {
        if (path.matches("/font/NotoS(ans|erif)CJK-Regular\\.ttc")) return new FileInputStream("/system/fonts/" + path.substring(6));
        return super.open(path);
    }

    private class Writer extends Bridge {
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

        // 다 썼으면 Read에 넘긴다. 저장하지 못했으면 false.
        @JavascriptInterface
        public boolean end(String source, String sum) {
            File file = part;
            part = null;
            try {
                writing.close();
            } catch (IOException e) {
                Log.e(TAG, "결과 저장 실패", e);
                file.delete();
                return false;
            } finally {
                writing = null;
            }
            return deliver(file, source, sum);
        }
    }
}
