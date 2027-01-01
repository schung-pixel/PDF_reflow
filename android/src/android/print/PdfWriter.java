package android.print;

import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;

/** WebView의 인쇄 어댑터를 시스템 대화상자 없이 돌려 PDF 파일로 받는다. 콜백 생성자가 패키지 전용이라 이 패키지에 둔다. */
public final class PdfWriter {
    public interface Result { void done(String error); }

    private PdfWriter() {}

    public static void write(PrintDocumentAdapter adapter, PrintAttributes attrs,
                             ParcelFileDescriptor out, Result result) {
        adapter.onStart();
        adapter.onLayout(null, attrs, new CancellationSignal(), new PrintDocumentAdapter.LayoutResultCallback() {
            @Override public void onLayoutFinished(PrintDocumentInfo info, boolean changed) {
                adapter.onWrite(new PageRange[]{PageRange.ALL_PAGES}, out, new CancellationSignal(),
                        new PrintDocumentAdapter.WriteResultCallback() {
                            @Override public void onWriteFinished(PageRange[] pages) { end(null); }
                            @Override public void onWriteFailed(CharSequence e) { end(String.valueOf(e)); }
                            @Override public void onWriteCancelled() { end("cancelled"); }
                        });
            }
            @Override public void onLayoutFailed(CharSequence e) { end(String.valueOf(e)); }
            @Override public void onLayoutCancelled() { end("cancelled"); }
            private void end(String error) { adapter.onFinish(); result.done(error); }
        }, new Bundle());
    }
}
