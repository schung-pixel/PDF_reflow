package io.github.schung_pixel.pdfreflow;

import java.io.BufferedOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * WebView가 나눠서 만든 PDF를 하나로 잇는다. 한글 뷰어의 PdfJoiner.kt를 옮긴 것.
 * WebView(Skia)가 쓰는 단순한 구조만 다루며, 다른 구조면 예외를 던진다. 되풀이되는 그림과 글꼴은 한 벌만 남긴다.
 */
final class PdfJoiner implements Closeable {
    private static final Pattern REF = Pattern.compile("\\b(\\d+) 0 R\\b");
    private static final Pattern NODE = Pattern.compile("/Type ?/Pages?\\b");

    private final OutputStream out;
    private long at;
    private final List<Long> offsets = new ArrayList<>(Arrays.asList(0L, 0L, 0L)); // 0은 비움, 1은 문서, 2는 쪽 나무의 뿌리
    private final Map<String, Integer> same = new HashMap<>();
    private final List<Integer> kids = new ArrayList<>();
    private int count;

    PdfJoiner(File file) throws IOException {
        out = new BufferedOutputStream(new FileOutputStream(file), 1 << 16);
        text("%PDF-1.4\n%\u00D3\u00EB\u00E9\u00E1\n");
    }

    void add(File file) throws IOException {
        try (RandomAccessFile f = new RandomAccessFile(file, "r")) {
            new Part(f).copy();
        }
    }

    /** 모두 이은 뒤 부른다. 쪽수를 돌려준다. */
    int finish() throws IOException {
        offsets.set(1, at);
        text("1 0 obj\n<</Type /Catalog\n/Pages 2 0 R>>\nendobj\n");
        offsets.set(2, at);
        StringBuilder list = new StringBuilder();
        for (int id : kids) list.append(list.length() == 0 ? "" : " ").append(id).append(" 0 R");
        text("2 0 obj\n<</Type /Pages\n/Count " + count + "\n/Kids [" + list + "]>>\nendobj\n");
        long xref = at;
        text("xref\n0 " + offsets.size() + "\n0000000000 65535 f \n");
        for (int i = 1; i < offsets.size(); i++) text(String.format(Locale.ROOT, "%010d 00000 n \n", offsets.get(i)));
        text("trailer\n<</Size " + offsets.size() + "\n/Root 1 0 R>>\nstartxref\n" + xref + "\n%%EOF\n");
        out.flush();
        return count;
    }

    @Override
    public void close() throws IOException {
        out.close();
    }

    private void write(byte[] b) throws IOException {
        out.write(b);
        at += b.length;
    }

    private void text(String s) throws IOException {
        write(s.getBytes(StandardCharsets.ISO_8859_1));
    }

    private int reserve() {
        offsets.add(0L);
        return offsets.size() - 1;
    }

    private static void need(boolean ok, String what) throws IOException {
        if (!ok) throw new IOException("PDF 구조가 다릅니다: " + what);
    }

    private static final class Obj {
        String dict;
        byte[] stream; // "stream"부터 끝까지. 없으면 null
    }

    private final class Part {
        private final RandomAccessFile f;
        private final long[] starts, ends;
        private final int root;
        private final Map<Integer, Integer> done = new HashMap<>();
        private final Set<Integer> open = new HashSet<>();

        Part(RandomAccessFile f) throws IOException {
            this.f = f;
            String tail = string(bytes(Math.max(0, f.length() - 1024), f.length()));
            Matcher m = Pattern.compile("startxref\\s+(\\d+)").matcher(tail);
            long xref = -1;
            while (m.find()) xref = Long.parseLong(m.group(1));
            need(xref >= 0, "startxref");
            String table = string(bytes(xref, f.length()));
            Matcher head = Pattern.compile("^xref\\s+0 (\\d+)\\s*\\n").matcher(table);
            need(head.find(), "xref");
            int n = Integer.parseInt(head.group(1));
            starts = new long[n];
            for (int i = 0; i < n; i++) {
                int p = head.end() + i * 20;
                starts[i] = table.charAt(p + 17) == 'n' ? Long.parseLong(table.substring(p, p + 10)) : -1;
            }
            long[] order = new long[n + 1];
            int used = 0;
            for (long s : starts) if (s >= 0) order[used++] = s;
            order[used++] = xref;
            Arrays.sort(order, 0, used);
            Map<Long, Long> next = new HashMap<>();
            for (int i = 0; i + 1 < used; i++) next.put(order[i], order[i + 1]);
            ends = new long[n];
            for (int i = 0; i < n; i++) ends[i] = next.getOrDefault(starts[i], -1L);
            Matcher r = Pattern.compile("/Root (\\d+) 0 R").matcher(table);
            need(r.find(head.end() + n * 20), "root");
            root = Integer.parseInt(r.group(1));
        }

        private byte[] bytes(long from, long to) throws IOException {
            byte[] b = new byte[(int) (to - from)];
            f.seek(from);
            f.readFully(b);
            return b;
        }

        private String string(byte[] b) {
            return new String(b, StandardCharsets.ISO_8859_1);
        }

        private String first(String pattern, String in) throws IOException {
            Matcher m = Pattern.compile(pattern).matcher(in);
            need(m.find(), pattern);
            return m.group(1);
        }

        void copy() throws IOException {
            int pages = Integer.parseInt(first("/Pages (\\d+) 0 R", read(root).dict));
            count += Integer.parseInt(first("/Count (\\d+)", read(pages).dict));
            kids.add(put(pages, true));
        }

        private Obj read(int id) throws IOException {
            need(starts[id] >= 0, "빈 객체");
            byte[] b = bytes(starts[id], ends[id]);
            String s = string(b);
            int from = s.indexOf(" obj") + 4;
            need(s.startsWith(id + " 0 obj"), "객체 번호");
            Matcher stream = Pattern.compile(">>\\s*stream\\r?\\n").matcher(s);
            boolean has = stream.find(from);
            int cut = has ? stream.start() + 2 : s.lastIndexOf("endobj");
            Obj o = new Obj();
            o.dict = s.substring(from, cut).trim();
            if (has) o.stream = Arrays.copyOfRange(b, cut, b.length);
            return o;
        }

        private int put(int id, boolean top) throws IOException {
            Integer had = done.get(id);
            if (had != null) return had;
            // 자식에서 부모로 되돌아오는 길에서는 번호만 먼저 정한다.
            if (!open.add(id)) {
                int to = reserve();
                done.put(id, to);
                return to;
            }
            Obj o = read(id);
            if (NODE.matcher(o.dict).find()) done.put(id, reserve());
            Matcher m = REF.matcher(o.dict);
            StringBuffer renamed = new StringBuffer();
            while (m.find()) m.appendReplacement(renamed, put(Integer.parseInt(m.group(1)), false) + " 0 R");
            m.appendTail(renamed);
            String dict = renamed.toString();
            if (top) dict = dict.replaceFirst("<<", "<</Parent 2 0 R\n");
            byte[] body = dict.getBytes(StandardCharsets.ISO_8859_1);
            String key;
            try {
                MessageDigest sum = MessageDigest.getInstance("SHA-256");
                sum.update(body);
                if (o.stream != null) sum.update(o.stream);
                key = Arrays.toString(sum.digest());
            } catch (NoSuchAlgorithmException e) {
                throw new IllegalStateException(e);
            }
            Integer fixed = done.get(id);
            if (fixed == null) {
                Integer twin = same.get(key);
                if (twin != null) {
                    done.put(id, twin);
                    return twin;
                }
            }
            int to = fixed != null ? fixed : reserve();
            done.put(id, to);
            if (fixed == null) same.put(key, to);
            offsets.set(to, at);
            text(to + " 0 obj\n");
            write(body);
            if (o.stream != null) write(o.stream);
            else text("\nendobj\n");
            return to;
        }
    }
}
