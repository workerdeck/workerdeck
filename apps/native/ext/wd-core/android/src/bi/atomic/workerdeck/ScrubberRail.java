package bi.atomic.workerdeck;

import android.animation.ValueAnimator;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.os.SystemClock;
import android.text.SpannableString;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.TextUtils;
import android.text.style.ForegroundColorSpan;

import bi.atomic.workerdeck.TranscriptSnapshot.Cluster;
import bi.atomic.workerdeck.TranscriptSnapshot.PeekLine;
import bi.atomic.workerdeck.TranscriptSnapshot.Rail;
import bi.atomic.workerdeck.TranscriptSnapshot.RailHit;

final class ScrubberRail {
    static final int WIDTH = 12;
    private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final DashPathEffect dash;
    private final float density;
    Rail rail;
    RailHit hit;
    float finger;
    private RailHit cached;
    private TerminalPalette theme;
    private int width;
    private StaticLayout[] rows;
    private int height;

    ScrubberRail(float density) {
        this.density = density;
        dash = new DashPathEffect(new float[]{3 * density, 3 * density}, 0);
    }

    boolean ready(int viewport) {
        return rail != null && Math.round(rail.height * density) == viewport;
    }

    boolean draw(Canvas canvas, TerminalPalette colors, int right, int viewport, long band) {
        if (!ready(viewport)) { return false; }
        float left = right - WIDTH * density;
        boolean pulse = false;
        for (Cluster item : rail.clusters) {
            float x = item.lane == 1 ? (left + right) / 2 : left;
            float end = item.lane == 0 ? (left + right) / 2 : right;
            float y = item.y * density;
            float bottom = y + item.height * density;
            ink.setColor(item.hue < 360 ? colors.name(item.hue) : colors.tones[item.tone]);
            switch (item.style) {
                case 1:
                    float head = Math.min(y + 2 * density, bottom);
                    canvas.drawRect(x, y, end, head, ink);
                    ink.setAlpha(64);
                    canvas.drawRect(x, head, end, bottom, ink);
                    break;
                case 4:
                    ink.setPathEffect(dash);
                    ink.setStrokeWidth(density);
                    canvas.drawLine(x, (y + bottom) / 2, end, (y + bottom) / 2, ink);
                    ink.setPathEffect(null);
                    break;
                default:
                    if (item.style == 2) { ink.setAlpha(140); }
                    if (item.style == 3 && ValueAnimator.areAnimatorsEnabled()) {
                        pulse = true;
                        ink.setAlpha(77 + Math.round(178 * Math.abs(SystemClock.uptimeMillis() % 1200 - 600) / 600f));
                    }
                    canvas.drawRect(x, y, end, bottom, ink);
            }
        }
        float y = (band >>> 32) * density;
        float bottom = y + (int) band * density;
        ink.setColor(colors.faint);
        ink.setAlpha(64);
        canvas.drawRect(left, y, right, bottom, ink);
        ink.setAlpha(255);
        ink.setStyle(Paint.Style.STROKE);
        ink.setStrokeWidth(1);
        canvas.drawRect(left + .5f, y + .5f, right - .5f, bottom - .5f, ink);
        ink.setStyle(Paint.Style.FILL);
        if (hit != null) { preview(canvas, colors, left, viewport); }
        else { cached = null; rows = null; }
        return pulse;
    }

    private StaticLayout text(CharSequence value, int color, int limit) {
        TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(color);
        paint.setTypeface(Typeface.MONOSPACE);
        paint.setTextSize(12 * density);
        return StaticLayout.Builder.obtain(value, 0, value.length(), paint, width).setIncludePad(false)
            .setMaxLines(limit).setEllipsize(TextUtils.TruncateAt.END).build();
    }

    private void preview(Canvas canvas, TerminalPalette colors, float left, int viewport) {
        float gap = 4 * density, pad = 6 * density;
        int available = (int) (Math.min(260 * density, left - 2 * gap) - 2 * pad);
        if (available <= 0 || viewport <= 2 * (gap + pad)) { return; }
        if (cached != hit || theme != colors || width != available) {
            width = available;
            theme = colors;
            cached = hit;
            rows = new StaticLayout[hit.lines.length + 1];
            rows[0] = text(hit.title, colors.faint, 1);
            height = rows[0].getHeight();
            for (int i = 0; i < hit.lines.length; i++) {
                PeekLine line = hit.lines[i];
                SpannableString value = new SpannableString(line.glyph + line.text);
                if (!line.glyph.isEmpty()) { value.setSpan(new ForegroundColorSpan(colors.dim), 0, line.glyph.length(), 0); }
                rows[i + 1] = text(value, colors.tones[line.tone], line.excerpt ? 2 : 1);
                height += rows[i + 1].getHeight();
            }
        }
        float h = Math.min(height + 2 * pad, viewport - 2 * gap);
        float x = left - gap - width - 2 * pad;
        float top = Math.max(gap, Math.min(finger - h / 2, viewport - gap - h));
        ink.setColor(colors.background);
        canvas.drawRoundRect(x, top, left - gap, top + h, gap, gap, ink);
        ink.setStyle(Paint.Style.STROKE);
        ink.setStrokeWidth(density);
        ink.setColor(colors.faint);
        ink.setAlpha(102);
        canvas.drawRoundRect(x, top, left - gap, top + h, gap, gap, ink);
        ink.setStyle(Paint.Style.FILL);
        canvas.save();
        canvas.clipRect(x, top, left - gap, top + h - pad);
        canvas.translate(x + pad, top + pad);
        for (StaticLayout row : rows) {
            row.draw(canvas);
            canvas.translate(0, row.getHeight());
        }
        canvas.restore();
    }
}
