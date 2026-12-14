package bi.atomic.workerdeck;

import java.util.ArrayDeque;

public final class SpeakerPicturesTest {
    private final ArrayDeque<Runnable> worker = new ArrayDeque<>(), main = new ArrayDeque<>();
    private long generation;
    private int requests, decoded, redraws;
    private byte[] bytes;
    private final SpeakerPictures<String> pictures = new SpeakerPictures<>(worker::add, main::add, () -> generation,
        key -> { requests++; return bytes; },
        data -> { decoded++; return Byte.toString(data[0]); },
        () -> redraws++);

    private String draw() {
        return pictures.get("person:ana", generation);
    }

    private void finish() {
        worker.remove().run();
        main.remove().run();
        assert worker.isEmpty() && main.isEmpty();
    }

    private void reuse() {
        assert draw() == null && draw() == null && requests == 0 && worker.size() == 1;
        finish();
        assert draw() == null && worker.isEmpty() && decoded == 0;
        bytes = new byte[]{1};
        generation++;
        assert draw() == null;
        worker.remove().run();
        assert draw() == null && worker.isEmpty() && decoded == 1 && redraws == 0;
        main.remove().run();
        assert draw().equals("1") && redraws == 1;
        bytes = bytes.clone();
        generation++;
        assert draw().equals("1");
        finish();
        assert decoded == 1 && redraws == 1;
        bytes = new byte[]{2};
        generation++;
        draw();
        finish();
        assert draw().equals("2") && decoded == 2 && redraws == 2;
        bytes = null;
        generation++;
        draw();
        finish();
        assert draw() == null && redraws == 3;
    }

    private void stale() {
        bytes = new byte[]{1};
        draw();
        worker.remove().run();
        generation++;
        assert draw() == null && worker.isEmpty();
        main.remove().run();
        assert redraws == 1 && draw() == null;
        worker.remove().run();
        pictures.close();
        main.remove().run();
        assert redraws == 1;
    }

    private static void reactionPortrait() {
        SpeakerPictures<Byte> pictures = new SpeakerPictures<>(Runnable::run, Runnable::run, () -> 1L,
            key -> new byte[]{(byte) (key.equals("person-key:ana") ? 2 : 1)}, data -> data[0], () -> {});
        assert pictures.get("person:ana", 1) == null;
        assert pictures.get("person-key:ana", 1) == null;
        assert pictures.get("person-key:ana", 1) == 2;
        assert pictures.get("person:ana", 1) == 1;
    }

    public static void main(String[] args) {
        reactionPortrait();
        new SpeakerPicturesTest().reuse();
        new SpeakerPicturesTest().stale();
    }
}
