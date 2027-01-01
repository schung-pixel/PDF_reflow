package io.github.schung_pixel.pdfreflow;

import android.content.Context;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.print.PdfWriter;
import android.print.PrintAttributes;
import android.util.Log;
import android.webkit.JavascriptInterface;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * HWP, HWPX 파일을 PDF로 바꾼다. 화면(assets/hwp)이 rhwp로 쪽을 그려 놓으면 WebView의 인쇄 기능이 몇 쪽씩 PDF로 옮기고,
 * 여기서 이어 붙인다. 공통 부분은 Convert.java.
 */
public class Hwp extends Convert {
    // 한글 파일의 형식 이름은 앱마다 다르다. 형식을 알려 주지 않고(octet-stream) 넘기는 곳도 많다.
    private static final String[] TYPES = {"application/x-hwp", "application/x-hwpx", "application/haansofthwp",
            "application/haansofthwpx", "application/vnd.hancom.hwp", "application/vnd.hancom.hwpx",
            "application/hwp", "application/hwpx", "application/hwp+zip"};
    private static final String ANY = "application/octet-stream";

    private final List<File> parts = new ArrayList<>(); // 화면 스레드에서만 만진다.
    private int round; // 버린 뒤에 늦게 온 결과를 가려낸다.

    /** 파일 고르기에 보일 형식. */
    static String[] types() {
        String[] all = Arrays.copyOf(TYPES, TYPES.length + 1);
        all[TYPES.length] = ANY;
        return all;
    }

    static boolean accepts(Context context, Uri uri) {
        if (Arrays.asList(TYPES).contains(context.getContentResolver().getType(uri))) return true;
        String name = name(context, uri, "").toLowerCase();
        return name.endsWith(".hwp") || name.endsWith(".hwpx");
    }

    @Override
    boolean supports(Uri uri) {
        return accepts(this, uri);
    }

    @Override
    String kind() {
        return "hwp";
    }

    @Override
    String bridgeName() {
        return "Hwp";
    }

    @Override
    Bridge bridge() {
        return new Printer();
    }

    @Override
    String unnamed() {
        return "문서.hwp";
    }

    @Override
    String extension() {
        return "(?i)\\.hwpx?$";
    }

    // 문서에서 나온 그림(SVG)이 스크립트를 실행하거나 밖의 자원을 부르지 못하게 막는다.
    @Override
    void headers(Map<String, String> headers) {
        headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; "
                + "font-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:");
    }

    @Override
    void discard() {
        round++;
        for (File f : parts) f.delete();
        parts.clear();
    }

    private boolean stale(int mine, String id) {
        return mine != round || web == null || current == null || !current.id.equals(id);
    }

    private void broken(String id, Exception e, String why) {
        Log.e(TAG, "PDF 만들기 실패: " + why, e);
        discard();
        if (web != null && current != null && current.id.equals(id)) web.evaluateJavascript("window.broken()", null);
    }

    private static int mils(double px) {
        return (int) Math.round(px / 96 * 1000);
    }

    // 지금 화면에 펼쳐 놓은 쪽들(크기가 모두 w×h)을 PDF 한 조각으로 쓴다.
    private void write(String id, double w, double h, int next, int total) {
        int mine = round;
        File part = new File(docs(), id + "." + parts.size() + ".part");
        parts.add(part);
        try {
            ParcelFileDescriptor fd = ParcelFileDescriptor.open(part, ParcelFileDescriptor.MODE_CREATE
                    | ParcelFileDescriptor.MODE_TRUNCATE | ParcelFileDescriptor.MODE_READ_WRITE);
            PrintAttributes attrs = new PrintAttributes.Builder()
                    .setMediaSize(new PrintAttributes.MediaSize("doc", "doc", mils(w), mils(h)))
                    .setResolution(new PrintAttributes.Resolution("doc", "doc", 600, 600))
                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                    .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                    .build();
            PdfWriter.write(web.createPrintDocumentAdapter("hwp"), attrs, fd, error -> {
                try {
                    fd.close();
                } catch (IOException e) {
                    Log.e(TAG, "닫기 실패", e);
                }
                runOnUiThread(() -> {
                    if (stale(mine, id)) part.delete();
                    else if (error != null || part.length() == 0) broken(id, null, String.valueOf(error));
                    else if (next < total) web.evaluateJavascript("window.batch(" + next + ")", null);
                    else join(id, total);
                });
            });
        } catch (IOException | RuntimeException e) {
            broken(id, e, "쓰기");
        }
    }

    private void join(String id, int total) {
        int mine = round;
        Doc doc = current;
        List<File> list = new ArrayList<>(parts);
        File whole = new File(docs(), id + ".whole");
        new Thread(() -> {
            Exception wrong = null;
            try {
                if (list.size() == 1) {
                    if (!list.get(0).renameTo(whole)) throw new IOException("이름 바꾸기 실패");
                } else {
                    try (PdfJoiner joiner = new PdfJoiner(whole)) {
                        for (File p : list) {
                            joiner.add(p);
                            p.delete();
                        }
                        int got = joiner.finish();
                        if (got != total) throw new IOException("쪽수 " + got + "/" + total);
                    }
                }
            } catch (IOException | RuntimeException e) {
                wrong = e;
            }
            Exception failed = wrong;
            runOnUiThread(() -> {
                if (stale(mine, id)) {
                    whole.delete();
                } else if (failed != null) {
                    whole.delete();
                    broken(id, failed, "잇기");
                } else {
                    parts.clear();
                    if (!deliver(whole, doc.name, doc.source)) broken(id, null, "저장");
                }
            });
        }).start();
    }

    private class Printer extends Bridge {
        // from쪽부터 next 앞쪽까지를 펼쳐 놓았다. 전체는 total쪽.
        @JavascriptInterface
        public void printReady(String id, int from, int next, int total, double w, double h) {
            runOnUiThread(() -> {
                if (current == null || !current.id.equals(id) || web == null) return;
                if (from == 0) discard(); // 다시 시도한 것이면 앞서 만들던 조각을 버린다.
                write(id, w, h, next, total);
            });
        }
    }
}
