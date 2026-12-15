package bi.atomic.workerdeck;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

final class TranscriptSnapshot {
    private final ByteBuffer buffer;

    TranscriptSnapshot(byte[] bytes) {
        buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        if (u8() != 5) {
            throw new IllegalArgumentException("Unsupported transcript snapshot");
        }
    }

    private int u8() { return buffer.get() & 255; }
    private int u16() { return buffer.getShort() & 65535; }

    private int bounded(int count, int minSize) {
        if (count < 0 || count > buffer.remaining() / minSize) {
            throw new IllegalArgumentException("Invalid snapshot count: " + count);
        }
        return count;
    }

    private String text(int length) {
        int start = buffer.position();
        buffer.position(start + length);
        return new String(buffer.array(), start, length, StandardCharsets.UTF_8);
    }

    private String string() { return text(u16()); }

    static final class Cluster {
        final int lane, tone, style, hue;
        final float y, height;

        Cluster(TranscriptSnapshot data) {
            lane = data.u8();
            tone = data.u8();
            style = data.u8();
            hue = data.u16();
            y = data.buffer.getFloat();
            height = data.buffer.getFloat();
        }
    }

    static final class Rail {
        final float height;
        final Cluster[] clusters;

        Rail(TranscriptSnapshot data) {
            height = data.buffer.getFloat();
            clusters = new Cluster[data.bounded(data.buffer.getInt(), 13)];
            for (int i = 0; i < clusters.length; i++) { clusters[i] = new Cluster(data); }
        }
    }

    static final class PeekLine {
        final int tone;
        final boolean excerpt;
        final String glyph, text;

        PeekLine(TranscriptSnapshot data) {
            tone = data.u8();
            excerpt = data.u8() != 0;
            glyph = data.string();
            text = data.string();
        }
    }

    static final class RailHit {
        final long token;
        final int row;
        final String title;
        final PeekLine[] lines;

        RailHit(TranscriptSnapshot data) {
            token = data.buffer.getLong();
            row = data.buffer.getInt();
            title = row == -2 ? "" : data.string();
            lines = new PeekLine[row == -2 ? 0 : data.bounded(data.u16(), 6)];
            for (int i = 0; i < lines.length; i++) { lines[i] = new PeekLine(data); }
        }
    }

    static final class Layout {
        final String[] keys;
        final int[] offsets, flags;
        final int[] prompts;
        final int reveal;
        final long nonce;
        int recap = -1;

        Layout(TranscriptSnapshot data, float density) {
            int count = data.bounded(data.buffer.getInt(), 7);
            keys = new String[count];
            offsets = new int[count + 1];
            flags = new int[count];
            int[] indices = new int[count];
            int promptsFound = 0;
            double height = 0;
            for (int i = 0; i < count; i++) {
                keys[i] = data.string();
                height += data.buffer.getFloat();
                offsets[i + 1] = (int) Math.round(height * density);
                flags[i] = data.u8();
                if ((flags[i] & 2) != 0) { indices[promptsFound++] = i; }
                if ((flags[i] & 4) != 0) {
                    recap = i;
                }
            }
            prompts = Arrays.copyOf(indices, promptsFound);
            reveal = data.buffer.getInt();
            nonce = data.buffer.getLong();
        }

        int row(int y) {
            int index = Arrays.binarySearch(offsets, y);
            return Math.min(keys.length - 1, Math.max(0, index < 0 ? -index - 2 : index));
        }

        int contentTop(int row, int line) {
            return offsets[row] + ((flags[row] & 1) != 0 ? line : 0);
        }

        int promptIndex(int first, int offset, int line) {
            int index = Arrays.binarySearch(prompts, first);
            if (index < 0) { index = -index - 2; }
            if (index >= 0 && contentTop(prompts[index], line) > offset) { index--; }
            return index;
        }

        int stripBottom(int index, int offset, int lead, int line, int rule) {
            if (contentTop(prompts[index], line) + lead * line >= offset) { return 0; }
            if (index + 1 == prompts.length) { return line + rule; }
            return Math.max(0, Math.min(line + rule, contentTop(prompts[index + 1], line) - offset));
        }

        int anchor(Layout old, int y) {
            int row = old.row(y);
            if (row < 0) { return y; }
            String key = old.keys[row];
            if (row < keys.length && keys[row].equals(key)) { return y + offsets[row] - old.offsets[row]; }
            for (int i = 0; i < keys.length; i++) {
                if (keys[i].equals(key)) { return y + offsets[i] - old.offsets[row]; }
            }
            return y;
        }
    }

    static final class Lines {
        final int start;
        final Line[][] rows;
        final int[] imageHeights;

        Lines(TranscriptSnapshot data) {
            start = data.buffer.getInt();
            rows = new Line[data.bounded(data.buffer.getInt(), 4)][];
            imageHeights = new int[rows.length];
            for (int i = 0; i < rows.length; i++) {
                Line[] row = new Line[data.bounded(data.buffer.getInt(), 24)];
                for (int j = 0; j < row.length; j++) {
                    row[j] = new Line(data);
                    if (row[j].image != null) { imageHeights[i] = Math.max(imageHeights[i], row[j].image.lines); }
                }
                rows[i] = row;
            }
        }

        Line[] at(int row) {
            return row >= start && row - start < rows.length ? rows[row - start] : null;
        }
    }

    static final class Image {
        final String tool, placeholder, path, key;
        final long seq, part;
        final int lines;

        Image(TranscriptSnapshot data) {
            tool = data.string();
            seq = data.buffer.getLong();
            part = data.buffer.getLong();
            data.string();
            data.buffer.getLong();
            lines = data.u16();
            data.string();
            placeholder = data.string();
            path = data.string();
            key = path.isEmpty() ? seq + "/" + tool + "/" + part : "host/" + tool + "/" + path;
        }
    }

    private static final class Offsets {
        private final byte[] data;
        private final int start;
        private int bytes, units;

        Offsets(ByteBuffer buffer) {
            data = buffer.array();
            start = buffer.position();
        }

        int at(int target) {
            if (target < bytes) { bytes = units = 0; }
            while (bytes < target) {
                int lead = data[start + bytes] & 255;
                bytes += lead < 128 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4;
                units += lead >= 240 ? 2 : 1;
            }
            return units;
        }
    }

    static final class Ink {
        final int start, end, kind, value;
        final String face, glyph;

        Ink(TranscriptSnapshot data, Offsets offsets, int role, String text) {
            int from = data.buffer.getInt();
            start = offsets.at(from);
            end = offsets.at(from + data.buffer.getInt());
            kind = data.u8();
            value = data.u16();
            face = kind == 3 ? data.string() : "";
            glyph = role == 2 && kind == 1 && end == start + 1 && text.charAt(start) > 127 ? text.charAt(start) + "\uFE0E" : null;
        }
    }

    static final class Line {
        private static final Ink[] NO_INK = new Ink[0];
        final int role, mark, hue;
        final String face;
        final Ink[] inks;
        final int tone, gutterTone, band, flags, indent, columns;
        final String gutter, text;
        final int[] runs;
        final long since;
        final Image image;

        Line(TranscriptSnapshot data) {
            tone = data.u8();
            gutterTone = data.u8();
            band = data.u8();
            flags = data.u8();
            indent = data.u16();
            columns = data.u16();
            gutter = data.string();
            int length = data.buffer.getInt();
            Offsets offsets = new Offsets(data.buffer);
            text = data.text(length);
            runs = new int[data.bounded(data.u16(), 9) * 3];
            for (int i = 0; i < runs.length; i += 3) {
                int from = data.buffer.getInt();
                runs[i] = offsets.at(from);
                runs[i + 1] = offsets.at(from + data.buffer.getInt());
                runs[i + 2] = data.u8();
            }
            since = has(128) ? (long) data.buffer.getDouble() : 0;
            image = has(64) ? new Image(data) : null;
            role = data.u8();
            mark = data.u8();
            hue = data.u16();
            face = data.string();
            int count = data.bounded(data.u16(), 11);
            inks = count == 0 ? NO_INK : new Ink[count];
            for (int i = 0; i < count; i++) { inks[i] = new Ink(data, offsets, role, text); }
        }

        static int firstBody(Line[] lines) {
            for (int i = 0; i < lines.length; i++) {
                if (lines[i].role == 0) { return i; }
            }
            return 0;
        }

        boolean has(int mask) { return (flags & mask) != 0; }
    }
}
