package bi.atomic.workerdeck;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.Handler;
import android.os.Looper;
import android.util.LruCache;
import java.lang.ref.WeakReference;
import java.util.HashSet;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

import bi.atomic.workerdeck.TranscriptSnapshot.Image;

final class TranscriptImages {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Executor DECODER = Executors.newSingleThreadExecutor();
    private final TranscriptView view;
    private final int handle;
    private final HashSet<String> loading = new HashSet<>(), failed = new HashSet<>();
    private final LruCache<String, Bitmap> cache = new LruCache<String, Bitmap>(16 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Bitmap bitmap) { return bitmap.getAllocationByteCount(); }
    };
    private final RectF target = new RectF();
    private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);

    TranscriptImages(TranscriptView view, int handle) {
        this.view = view;
        this.handle = handle;
    }

    void draw(Canvas canvas, Image image, float x, float y, float width, float height, float baseline, Paint ink) {
        Bitmap bitmap = cache.get(image.key);
        if (bitmap == null) {
            boolean unavailable = failed.contains(image.key);
            canvas.drawText(unavailable ? "image unavailable" : image.placeholder, x, y + baseline, ink);
            if (!unavailable && loading.add(image.key)) {
                TranscriptView.image(handle, new Request(this, image.key), image.tool, image.seq, image.part, image.path);
            }
            return;
        }
        float scale = Math.min(width / bitmap.getWidth(), height / bitmap.getHeight());
        float top = y + (height - bitmap.getHeight() * scale) / 2;
        target.set(x, top, x + bitmap.getWidth() * scale, top + bitmap.getHeight() * scale);
        canvas.drawBitmap(bitmap, null, target, paint);
    }

    static final class Request {
        private final WeakReference<TranscriptImages> owner;
        private final String key;

        Request(TranscriptImages owner, String key) {
            this.owner = new WeakReference<>(owner);
            this.key = key;
        }

        public void complete(byte[] bytes) {
            DECODER.execute(() -> {
                if (owner.get() == null) { return; }
                Bitmap bitmap = decode(bytes);
                MAIN.post(() -> {
                    TranscriptImages images = owner.get();
                    if (images == null) { return; }
                    images.loading.remove(key);
                    if (bitmap == null) { images.failed.add(key); }
                    else { images.cache.put(key, bitmap); }
                    images.view.invalidate();
                });
            });
        }

        private Bitmap decode(byte[] bytes) {
            if (bytes.length == 0) { return null; }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            if (options.outWidth <= 0 || options.outHeight <= 0) { return null; }
            options.inJustDecodeBounds = false;
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 1024) {
                options.inSampleSize *= 2;
            }
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        }
    }
}
