package bi.atomic.workerdeck;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.concurrent.Executor;
import java.util.function.Function;
import java.util.function.LongSupplier;

final class SpeakerPictures<T> {
    private static final class Entry<T> {
        final long generation;
        final byte[] digest;
        final T photo;

        Entry(long generation, byte[] digest, T photo) {
            this.generation = generation;
            this.digest = digest;
            this.photo = photo;
        }
    }

    private final LinkedHashMap<String, Entry<T>> cache = new LinkedHashMap<>(64, 0.75f, true);
    private final HashSet<String> pending = new HashSet<>();
    private final Executor worker, main;
    private final LongSupplier current;
    private final Function<String, byte[]> fetch;
    private final Function<byte[], T> decode;
    private Runnable redraw;

    SpeakerPictures(Executor worker, Executor main, LongSupplier current, Function<String, byte[]> fetch, Function<byte[], T> decode, Runnable redraw) {
        this.worker = worker;
        this.main = main;
        this.current = current;
        this.fetch = fetch;
        this.decode = decode;
        this.redraw = redraw;
    }

    void close() {
        redraw = null;
        cache.clear();
    }

    T get(String key, long generation) {
        Entry<T> previous = cache.get(key);
        if ((previous == null || previous.generation != generation) && pending.add(key)) {
            worker.execute(() -> load(key, generation, previous));
        }
        return previous == null ? null : previous.photo;
    }

    private void load(String key, long generation, Entry<T> previous) {
        byte[] bytes = fetch.apply(key);
        byte[] digest = bytes == null ? null : digest(bytes);
        T photo = null;
        if (bytes != null) {
            photo = previous != null && Arrays.equals(previous.digest, digest) ? previous.photo : decode.apply(bytes);
        }
        Entry<T> result = new Entry<>(generation, digest, photo);
        main.execute(() -> publish(key, result));
    }

    private void publish(String key, Entry<T> result) {
        pending.remove(key);
        if (redraw == null) { return; }
        if (current.getAsLong() == result.generation) {
            Entry<T> old = cache.put(key, result);
            if (cache.size() > 48) { cache.remove(cache.keySet().iterator().next()); }
            if (result.photo == (old == null ? null : old.photo)) { return; }
        }
        redraw.run();
    }

    private static byte[] digest(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }
}
