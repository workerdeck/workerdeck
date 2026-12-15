package bi.atomic.workerdeck;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

import bi.atomic.workerdeck.TranscriptSnapshot.Rail;
import bi.atomic.workerdeck.TranscriptSnapshot.RailHit;
import bi.atomic.workerdeck.TranscriptSnapshot.Layout;
import bi.atomic.workerdeck.TranscriptSnapshot.Line;
import bi.atomic.workerdeck.TranscriptSnapshot.Lines;

public final class TranscriptSnapshotTest {
    private static ByteBuffer snapshot() {
        return ByteBuffer.allocate(512).order(ByteOrder.LITTLE_ENDIAN).put((byte) 5);
    }

    private static void string(ByteBuffer buffer, String value) {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        buffer.putShort((short) bytes.length).put(bytes);
    }

    private static Layout layout(String... keys) {
        ByteBuffer bytes = snapshot().putInt(keys.length);
        for (String key : keys) {
            string(bytes, key);
            bytes.putFloat(17.5f).put((byte) (key.startsWith("prompt") ? 3 : 0));
        }
        bytes.putInt(-1).putLong(0);
        return new Layout(new TranscriptSnapshot(bytes.array()), 2);
    }

    private static void invalidCount(Runnable decode) {
        try {
            decode.run();
            throw new AssertionError("Invalid count accepted");
        } catch (IllegalArgumentException expected) {
            assert expected.getMessage().contains("snapshot count");
        }
    }

    private static void scrubber() {
        ByteBuffer bytes = snapshot().putFloat(480).putInt(1);
        bytes.put((byte) 1).put((byte) 0).put((byte) 1).putShort((short) 250).putFloat(3).putFloat(20);
        Rail rail = new Rail(new TranscriptSnapshot(Arrays.copyOf(bytes.array(), bytes.position())));
        assert rail.height == 480 && rail.clusters.length == 1;
        assert rail.clusters[0].lane == 1 && rail.clusters[0].style == 1 && rail.clusters[0].hue == 250;
        assert rail.clusters[0].y == 3 && rail.clusters[0].height == 20;
        invalidCount(() -> new Rail(new TranscriptSnapshot(Arrays.copyOf(bytes.array(), bytes.position() - 1))));
        invalidCount(() -> new Rail(new TranscriptSnapshot(snapshot().putFloat(1).putInt(-1).array())));
        ByteBuffer hit = snapshot().putLong(99).putInt(8);
        string(hit, "response");
        hit.putShort((short) 1).put((byte) 0).put((byte) 1);
        string(hit, "● ");
        string(hit, "Ready");
        RailHit peek = new RailHit(new TranscriptSnapshot(Arrays.copyOf(hit.array(), hit.position())));
        assert peek.token == 99 && peek.row == 8 && peek.title.equals("response");
        assert peek.lines[0].excerpt && peek.lines[0].glyph.equals("● ") && peek.lines[0].text.equals("Ready");
        RailHit miss = new RailHit(new TranscriptSnapshot(Arrays.copyOf(snapshot().putLong(5).putInt(-2).array(), 13)));
        assert miss.token == 5 && miss.row == -2 && miss.lines.length == 0;
        invalidCount(() -> new RailHit(new TranscriptSnapshot(snapshot().putLong(1).putInt(0).putInt(0xffff0000).array())));
    }

    private static void reactionPortrait() {
        ByteBuffer bytes = snapshot().putInt(0).putInt(1).putInt(1);
        bytes.putLong(0);
        string(bytes, "");
        byte[] text = "☺  Ana".getBytes(StandardCharsets.UTF_8);
        bytes.putInt(text.length).put(text).putShort((short) 0);
        bytes.putInt(0xffff0002);
        string(bytes, "");
        bytes.putShort((short) 2).putInt(0).putInt(3).put((byte) 1).putShort((short) 8);
        bytes.putInt(5).putInt(3).put((byte) 3).putShort((short) 58);
        string(bytes, "person-key:ana");
        Line footer = new Lines(new TranscriptSnapshot(bytes.array())).at(0)[0];
        assert footer.inks[0].glyph.equals("☺\uFE0E");
        TranscriptSnapshot.Ink ink = footer.inks[1];
        assert ink.glyph == null;
        assert footer.role == 2 && footer.text.substring(ink.start, ink.end).equals("Ana");
        assert ink.face.equals("person-key:ana");
    }

    public static void main(String[] args) {
        reactionPortrait();
        scrubber();
        for (int count : new int[]{-1, Integer.MAX_VALUE}) {
            invalidCount(() -> new Layout(new TranscriptSnapshot(snapshot().putInt(count).array()), 1));
            invalidCount(() -> new Lines(new TranscriptSnapshot(snapshot().putInt(0).putInt(count).array())));
            invalidCount(() -> new Lines(new TranscriptSnapshot(snapshot().putInt(0).putInt(1).putInt(count).array())));
        }
        ByteBuffer minimal = snapshot().putInt(0).putInt(1).putInt(1);
        int line = minimal.position();
        byte[] exact = Arrays.copyOf(minimal.array(), line + 24);
        assert new Lines(new TranscriptSnapshot(exact)).at(0).length == 1;
        ByteBuffer record = ByteBuffer.wrap(exact).order(ByteOrder.LITTLE_ENDIAN);
        record.putShort(line + 14, (short) 1);
        invalidCount(() -> new Lines(new TranscriptSnapshot(exact)));
        record.putShort(line + 14, (short) 0).putShort(line + 22, (short) 1);
        invalidCount(() -> new Lines(new TranscriptSnapshot(exact)));

        Layout old = layout("a", "b", "c");
        assert old.row(34) == 0 && old.row(35) == 1 && old.row(105) == 2;
        assert layout("x", "a", "b", "c").anchor(old, 38) == 73;
        assert layout("a", "b", "c", "d").anchor(old, 38) == 38;
        assert layout("a", "c").anchor(old, 38) == 38;
        assert layout().row(0) == -1;

        Layout prompts = layout("prompt1", "a", "b", "prompt2", "c");
        assert prompts.promptIndex(0, 16, 17) == -1;
        assert prompts.contentTop(0, 17) == 17;
        assert prompts.stripBottom(0, 34, 1, 17, 1) == 0;
        assert prompts.stripBottom(0, 35, 1, 17, 1) == 18;
        assert prompts.promptIndex(3, 115, 17) == 0;
        assert prompts.stripBottom(0, 115, 1, 17, 1) == 7;
        assert prompts.promptIndex(3, 122, 17) == 1;
        assert prompts.stripBottom(0, 122, 1, 17, 1) == 0;
        assert prompts.stripBottom(1, 139, 1, 17, 1) == 0;
        assert prompts.stripBottom(1, 140, 1, 17, 1) == 18;
        assert prompts.stripBottom(1, 123, 0, 17, 1) == 18;

        ByteBuffer prompt = snapshot().putInt(0).putInt(1).putInt(2);
        int heading = prompt.position();
        prompt.put(heading + 16, (byte) 1);
        int body = heading + 24;
        prompt.put(body + 2, (byte) 1).putShort(body + 18, (short) 58);
        Line[] row = new Lines(new TranscriptSnapshot(prompt.array())).at(0);
        Line pinned = row[Line.firstBody(row)];
        assert pinned.band == 1 && pinned.hue == 58;

        ByteBuffer bytes = snapshot().putInt(40).putInt(1).putInt(2);
        bytes.putInt(0xe0000102).putShort((short) 3).putShort((short) 2);
        string(bytes, ">");
        byte[] text = "é🟢ready".getBytes(StandardCharsets.UTF_8);
        bytes.putInt(text.length).put(text);
        bytes.putShort((short) 2).putInt(2).putInt(4).put((byte) 1).putInt(6).putInt(5).put((byte) 2);
        bytes.putDouble(1234);
        string(bytes, "tool");
        bytes.putLong(10).putLong(2);
        string(bytes, "image/png");
        bytes.putLong(120).putShort((short) 5);
        string(bytes, "a.png");
        string(bytes, "picture");
        string(bytes, "/a.png");
        bytes.putInt(0x00b40501);
        string(bytes, "self");
        bytes.putShort((short) 3);
        bytes.putInt(0).putInt(2).put((byte) 2).putShort((short) 250);
        bytes.putInt(2).putInt(4).put((byte) 1).putShort((short) 3);
        bytes.putInt(6).putInt(5).put((byte) 3).putShort((short) 180);
        string(bytes, "agent:reader");
        bytes.putLong(0);
        string(bytes, "");
        bytes.putInt(1).put((byte) 'x').putShort((short) 0).putLong(0xffff0000L);
        Lines lines = new Lines(new TranscriptSnapshot(bytes.array()));
        assert lines.at(39) == null && lines.at(41) == null;
        Line item = lines.at(40)[0];
        assert Line.firstBody(lines.at(40)) == 1;
        assert Line.firstBody(new Line[]{item}) == 0;
        assert lines.at(40)[1].text.equals("x");
        assert lines.at(40)[1].hue == 0xffff && lines.at(40)[1].inks.length == 0;
        assert item.role == 1 && item.mark == 5 && item.hue == 180 && item.face.equals("self");
        assert item.inks.length == 3 && item.inks[0].kind == 2 && item.inks[0].value == 250;
        assert item.inks[1].kind == 1 && item.inks[1].start == 1 && item.inks[1].end == 3;
        assert item.inks[2].start == 3 && item.inks[2].end == 8 && item.inks[2].face.equals("agent:reader");
        assert item.has(32) && item.tone == 2 && item.gutterTone == 1 && item.indent == 3;
        assert Arrays.equals(item.runs, new int[]{1, 3, 1, 3, 8, 2});
        assert item.since == 1234 && item.image.lines == 5 && item.image.path.equals("/a.png");
        try {
            new TranscriptSnapshot(new byte[]{4});
            throw new AssertionError("Old snapshot accepted");
        } catch (IllegalArgumentException expected) {
            assert expected.getMessage().contains("snapshot");
        }
    }
}
