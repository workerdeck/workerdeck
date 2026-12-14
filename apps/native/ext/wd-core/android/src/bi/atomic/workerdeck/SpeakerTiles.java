package bi.atomic.workerdeck;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.icu.text.BreakIterator;
import android.util.LruCache;
import java.util.Locale;
import java.util.Optional;

final class SpeakerTiles {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final LruCache<String, String> initials = new LruCache<>(64);
    private final BreakIterator characters = BreakIterator.getCharacterInstance(Locale.ROOT);
    private final float density;
    private final Paint bitmapPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final RobotFace renderer = new RobotFace();
    private final LruCache<String, Optional<Bitmap>> large = new LruCache<>(48);
    private final LruCache<String, Optional<Bitmap>> small = new LruCache<>(48);
    private final LruCache<String, Optional<Bitmap>> pictures = new LruCache<>(48);
    private final Path clip = new Path();
    private final RectF target = new RectF();
    private int session;
    private boolean dark;
    private long generation;

    void begin(int handle, boolean night) {
        long version = TranscriptView.faceGeneration(handle);
        if (session == handle && dark == night && generation == version) { return; }
        if (session != handle || generation != version) { pictures.evictAll(); }
        session = handle;
        dark = night;
        generation = version;
        large.evictAll();
        small.evictAll();
        initials.evictAll();
    }

    private Bitmap picture(String key) {
        Optional<Bitmap> cached = pictures.get(key);
        if (cached == null) {
            cached = Optional.ofNullable(TranscriptImages.decode(TranscriptView.facePicture(session, key), 128));
            pictures.put(key, cached);
        }
        return cached.orElse(null);
    }

    private Bitmap robot(String key, boolean mini) {
        LruCache<String, Optional<Bitmap>> cache = mini ? small : large;
        Optional<Bitmap> cached = cache.get(key);
        if (cached != null) { return cached.orElse(null); }
        int size = mini ? 14 : 20;
        String ops = TranscriptView.faceOps(session, key, size, dark ? 1 : 0);
        Bitmap face = ops == null ? null : renderer.render(ops, Math.round(size * density));
        cache.put(key, Optional.ofNullable(face));
        return face;
    }

    SpeakerTiles(float density) {
        this.density = density;
        paint.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        paint.setTextAlign(Paint.Align.CENTER);
        paint.setStrokeWidth(density);
    }

    private String initial(String key, String text, int start, int end) {
        String initial = initials.get(key);
        if (initial == null || !text.startsWith(initial, start)) {
            characters.setText(text);
            int next = characters.following(start);
            initial = next > start && next <= end ? text.substring(start, next).toUpperCase(Locale.ROOT) : "?";
            initials.put(key, initial);
        }
        return initial;
    }

    void draw(Canvas canvas, TerminalPalette colors, String key, String text, int start, int end, int hue, float x, float y, boolean mini, boolean read) {
        Bitmap face = robot(key, mini);
        if (face != null) {
            bitmapPaint.setAlpha(read ? 115 : 255);
            canvas.drawBitmap(face, x - face.getWidth() / 2f, y - face.getHeight() / 2f, bitmapPaint);
            return;
        }
        Bitmap photo = picture(key);
        float side = density * (mini ? 14 : 20) * 0.8125f;
        float half = (side - density) / 2;
        float radius = side * 0.23f;
        int alpha = read ? 115 : 255;
        if (photo == null) {
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(colors.wash(hue));
            paint.setAlpha(paint.getAlpha() * alpha / 255);
            canvas.drawRoundRect(x - half, y - half, x + half, y + half, radius, radius, paint);
        } else {
            float scale = side / Math.min(photo.getWidth(), photo.getHeight());
            float w = photo.getWidth() * scale / 2;
            float h = photo.getHeight() * scale / 2;
            target.set(x - w, y - h, x + w, y + h);
            clip.rewind();
            clip.addRoundRect(x - half, y - half, x + half, y + half, radius, radius, Path.Direction.CW);
            canvas.save();
            canvas.clipPath(clip);
            bitmapPaint.setAlpha(alpha);
            canvas.drawBitmap(photo, null, target, bitmapPaint);
            canvas.restore();
        }
        paint.setStyle(Paint.Style.STROKE);
        paint.setColor(colors.name(hue));
        paint.setAlpha(Math.round(alpha * 0.6f));
        canvas.drawRoundRect(x - half, y - half, x + half, y + half, radius, radius, paint);
        if (photo != null) { return; }
        paint.setStyle(Paint.Style.FILL);
        paint.setAlpha(alpha);
        paint.setTextSize(density * (mini ? 8 : 9));
        canvas.drawText(initial(key, text, start, end), x, y - (paint.ascent() + paint.descent()) / 2, paint);
    }
}
