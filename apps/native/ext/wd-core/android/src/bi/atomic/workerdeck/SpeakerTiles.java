package bi.atomic.workerdeck;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.icu.text.BreakIterator;
import android.util.LruCache;
import java.util.Locale;

final class SpeakerTiles {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final LruCache<String, String> initials = new LruCache<>(64);
    private final BreakIterator characters = BreakIterator.getCharacterInstance(Locale.ROOT);
    private final float density;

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
        float size = density * (mini ? 14 : 20);
        float half = (size * 0.8125f - density) / 2;
        float radius = size * 0.8125f * 0.23f;
        int alpha = read ? 115 : 255;
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(colors.wash(hue));
        paint.setAlpha(paint.getAlpha() * alpha / 255);
        canvas.drawRoundRect(x - half, y - half, x + half, y + half, radius, radius, paint);
        paint.setStyle(Paint.Style.STROKE);
        paint.setColor(colors.name(hue));
        paint.setAlpha(Math.round(alpha * 0.6f));
        canvas.drawRoundRect(x - half, y - half, x + half, y + half, radius, radius, paint);
        paint.setStyle(Paint.Style.FILL);
        paint.setAlpha(alpha);
        paint.setTextSize(density * (mini ? 8 : 9));
        canvas.drawText(initial(key, text, start, end), x, y - (paint.ascent() + paint.descent()) / 2, paint);
    }
}
