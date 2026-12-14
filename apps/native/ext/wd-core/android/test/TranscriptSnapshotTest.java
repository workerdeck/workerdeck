package bi.atomic.workerdeck;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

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
            bytes.putFloat(17.5f).put((byte) 0);
        }
        bytes.putInt(-1).putLong(0);
        return new Layout(new TranscriptSnapshot(bytes.array()), 2);
    }

    public static void main(String[] args) {
        Layout old = layout("a", "b", "c");
        assert old.row(34) == 0 && old.row(35) == 1 && old.row(105) == 2;
        assert layout("x", "a", "b", "c").anchor(old, 38) == 73;
        assert layout("a", "b", "c", "d").anchor(old, 38) == 38;
        assert layout("a", "c").anchor(old, 38) == 38;
        assert layout().row(0) == -1;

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
        bytes.putInt(1);
        string(bytes, "self");
        bytes.putShort((short) 1).putInt(6).putInt(5).put((byte) 3).putShort((short) 180);
        string(bytes, "agent:reader");
        bytes.putLong(0);
        string(bytes, "");
        bytes.putInt(1).put((byte) 'x').putShort((short) 0).putLong(0);
        Lines lines = new Lines(new TranscriptSnapshot(bytes.array()));
        assert lines.at(39) == null && lines.at(41) == null;
        Line item = lines.at(40)[0];
        assert lines.at(40)[1].text.equals("x");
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
