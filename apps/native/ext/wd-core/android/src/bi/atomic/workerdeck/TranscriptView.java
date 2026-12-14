package bi.atomic.workerdeck;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.widget.OverScroller;
import android.view.inputmethod.InputMethodManager;
import java.util.Arrays;
import org.json.JSONException;
import org.json.JSONObject;

import bi.atomic.workerdeck.TranscriptSnapshot.Layout;
import bi.atomic.workerdeck.TranscriptSnapshot.Line;
import bi.atomic.workerdeck.TranscriptSnapshot.Lines;

public final class TranscriptView extends View {
    private static native int cells(String text);
    private static native void pin(int handle, int row);
    private static native void press(int handle, int row, int index);
    static native void image(int handle, Object request, String tool, long seq, long part, String path);
    private static native void metrics(int handle, double cell, double line, double width, double fontSize);
    private static native void visible(int handle, int first, int last);

    private static final String[] PULSE = {"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"};
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final float density, cell, baseline;
    private final int line;
    private final TerminalPalette light, night;
    private TerminalPalette colors;
    private final GestureDetector gestures;
    private final OverScroller scroller;
    private final ViewTreeObserver.OnGlobalLayoutListener keyboardLayout = this::measureKeyboard;
    private final Rect visibleFrame = new Rect();
    private final int[] location = new int[2];
    private int keyboard;
    private Sink sink;
    private TranscriptImages images;
    private Layout layout;
    private Lines lines;
    private int handle, inset, offset, first = -1, last = -1;
    private boolean pinned = true;
    private int sticky = -1, stripBottom, requested = -1;
    private Line prompt;
    private long revealed, nextTick;
    private final Runnable tick = this::invalidate;

    public TranscriptView(Context context, String theme, String tones, String bands) throws JSONException {
        super(context);
        JSONObject vars = new JSONObject(theme).getJSONObject("cssVars");
        String[] names = tones.split("\n"), fills = bands.split("\n");
        light = new TerminalPalette(vars.getJSONObject("light"), names, fills);
        night = new TerminalPalette(vars.getJSONObject("dark"), names, fills);
        colors = light;
        density = getResources().getDisplayMetrics().density;
        paint.setTypeface(Typeface.MONOSPACE);
        paint.setTextSize(12 * density);
        cell = paint.measureText("0");
        line = Math.max(Math.round(17 * density), (int) Math.ceil(paint.getFontSpacing()));
        baseline = (line - paint.ascent() - paint.descent()) / 2;
        scroller = new OverScroller(context);
        gestures = new GestureDetector(context, new Gestures());
        gestures.setIsLongpressEnabled(false);
    }

    public Object bind(int session) {
        handle = session;
        images = session == 0 ? null : new TranscriptImages(this, session);
        scroller.forceFinished(true);
        layout = null;
        lines = null;
        first = last = -1;
        offset = 0;
        sticky = requested = -1;
        prompt = null;
        revealed = 0;
        pinned = true;
        sink = session == 0 ? null : new Sink();
        measureTerminal();
        invalidate();
        return sink;
    }

    public void dark(boolean dark) {
        colors = dark ? night : light;
        invalidate();
    }

    public void inset(double bottom) {
        inset = Math.max(0, (int) Math.round(bottom * density));
        position(pinned ? bottom() : offset);
    }

    private final class Sink {
        private Layout pending;

        public void pinned(byte[] bytes) {
            Lines response = new Lines(new TranscriptSnapshot(bytes));
            main.post(() -> {
                if (sink != this || response.start != requested) { return; }
                Line[] row = response.at(requested);
                if (row != null && row.length > 0) {
                    prompt = row[0];
                    invalidate();
                }
            });
        }

        public void layout(byte[] bytes) {
            pending = new Layout(new TranscriptSnapshot(bytes), density);
        }

        public void lines(byte[] bytes) {
            Layout pair = pending;
            pending = null;
            Lines window = new Lines(new TranscriptSnapshot(bytes));
            main.post(() -> {
                if (sink == this) { apply(pair, window); }
            });
        }
    }

    private void apply(Layout pair, Lines window) {
        lines = window;
        if (pair != null) {
            if (!pinned && layout != null) { offset = pair.anchor(layout, offset); }
            layout = pair;
            sticky = requested = -1;
            prompt = null;
            first = last = -1;
            if (pinned) { offset = bottom(); }
            if (pair.reveal >= 0 && pair.reveal < pair.keys.length && pair.nonce != revealed) {
                revealed = pair.nonce;
                offset = Math.min(offset, pair.offsets[pair.reveal]);
                pinned = offset >= bottom();
            }
        }
        position(offset);
    }

    private void measureTerminal() {
        if (handle != 0 && getWidth() > 2 * cell) {
            metrics(handle, cell / density, line / density, Math.floor((getWidth() - 2 * cell) / density), paint.getTextSize() / density);
        }
    }

    @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        if (w != oldW) { measureTerminal(); }
        position(pinned ? bottom() : offset);
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        getViewTreeObserver().addOnGlobalLayoutListener(keyboardLayout);
    }

    @Override protected void onDetachedFromWindow() {
        getViewTreeObserver().removeOnGlobalLayoutListener(keyboardLayout);
        super.onDetachedFromWindow();
    }

    private void measureKeyboard() {
        WindowInsets insets = getRootWindowInsets();
        if (insets == null) { return; }
        getWindowVisibleDisplayFrame(visibleFrame);
        getLocationOnScreen(location);
        int overlap = location[1] + getHeight() - visibleFrame.bottom;
        int height = overlap > insets.getStableInsetBottom() ? overlap : 0;
        if (height != keyboard) {
            keyboard = height;
            position(pinned ? bottom() : offset);
        }
    }

    private int viewport() { return Math.max(1, getHeight() - inset - keyboard); }

    private int bottom() {
        return layout == null ? 0 : Math.max(0, layout.offsets[layout.keys.length] - viewport());
    }

    private void position(int y) {
        offset = Math.max(0, Math.min(bottom(), y));
        if (layout != null && layout.keys.length > 0 && getHeight() > 0) {
            int start = layout.row(offset);
            int end = layout.row(offset + viewport() - 1);
            if (start != first || end != last) {
                first = start;
                last = end;
                visible(handle, first, last);
            }
        }
        invalidate();
    }

    private void scroll(int y) {
        position(y);
        pinned = bottom() - offset <= 44 * density;
    }

    private final class Gestures extends GestureDetector.SimpleOnGestureListener {
        private int start;
        private boolean moving;

        @Override public boolean onDown(MotionEvent e) {
            start = offset;
            moving = !scroller.isFinished();
            scroller.forceFinished(true);
            return true;
        }

        @Override public boolean onSingleTapUp(MotionEvent event) {
            dismissKeyboard();
            if (moving || offset != start || first < 0 || event.getY() >= viewport()) { return true; }
            if (sticky >= 0 && event.getY() < stripBottom) {
                position(contentTop(sticky));
                pinned = offset == bottom();
                return true;
            }
            int y = offset + (int) event.getY();
            if (y >= layout.offsets[layout.keys.length]) { return true; }
            int row = layout.row(y);
            Line[] plan = lines.at(row);
            int index = Math.max(0, (y - contentTop(row)) / line);
            if (plan != null && index < plan.length && plan[index].has(32)) { press(handle, row, index); }
            return true;
        }

        @Override public boolean onScroll(MotionEvent down, MotionEvent move, float dx, float dy) {
            if (!moving) { dismissKeyboard(); }
            moving = true;
            scroll(offset + Math.round(dy));
            return true;
        }

        @Override public boolean onFling(MotionEvent down, MotionEvent up, float vx, float vy) {
            scroller.fling(0, offset, 0, Math.round(-vy), 0, 0, 0, bottom());
            postInvalidateOnAnimation();
            return true;
        }
    }

    private void dismissKeyboard() {
        InputMethodManager input = getContext().getSystemService(InputMethodManager.class);
        if (input != null) { input.hideSoftInputFromWindow(getWindowToken(), 0); }
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        gestures.onTouchEvent(event);
        if (event.getActionMasked() == MotionEvent.ACTION_UP && pinned && scroller.isFinished()) {
            position(bottom());
        }
        return true;
    }

    @Override public void computeScroll() {
        if (scroller.computeScrollOffset()) {
            scroll(scroller.getCurrY());
            if (pinned && scroller.isFinished()) { position(bottom()); }
            postInvalidateOnAnimation();
        }
    }

    private int contentTop(int row) {
        return layout.offsets[row] + ((layout.flags[row] & 1) != 0 ? line : 0);
    }

    @Override protected void onDraw(Canvas canvas) {
        main.removeCallbacks(tick);
        nextTick = Long.MAX_VALUE;
        if (layout == null || lines == null || first < 0) { return; }
        canvas.clipRect(0, 0, getWidth(), viewport());
        for (int row = first; row <= last; row++) {
            Line[] plan = lines.at(row);
            if (plan == null) { continue; }
            int top = contentTop(row) - offset;
            int start = Math.max(0, -top / line);
            for (int i = start; i < plan.length && top + i * line < viewport(); i++) {
                drawLine(canvas, plan[i], top + i * line, row < layout.recap);
            }
            int height = lines.imageHeights[row - lines.start];
            if (height == 0) { continue; }
            for (int i = Math.max(0, start - height + 1); i < plan.length && top + i * line < viewport(); i++) {
                Line item = plan[i];
                if (item.image == null || i + item.image.lines <= start) { continue; }
                float x = cell * (1 + item.indent + item.columns + (item.has(4) ? 2 : 0));
                paint.setColor(colors.dim);
                images.draw(canvas, item.image, x, top + i * line, getWidth() - x - cell, item.image.lines * line, baseline, paint);
            }
        }
        drawSticky(canvas);
        if (nextTick != Long.MAX_VALUE) { main.postDelayed(tick, nextTick); }
    }

    private void drawSticky(Canvas canvas) {
        sticky = -1;
        int[] prompts = layout.prompts;
        int index = Arrays.binarySearch(prompts, first);
        if (index < 0) { index = -index - 2; }
        if (index >= 0 && contentTop(prompts[index]) > offset) { index--; }
        if (index < 0 || contentTop(prompts[index]) == offset) { return; }
        int row = prompts[index];
        Line[] held = lines.at(row);
        if (requested != row) {
            requested = row;
            prompt = null;
            if (held == null) { pin(handle, row); }
        }
        if (held != null && held.length > 0) { prompt = held[0]; }
        if (prompt == null) { return; }
        sticky = row;
        int rule = Math.round(density);
        stripBottom = line + rule;
        if (index + 1 < prompts.length) { stripBottom = Math.min(stripBottom, contentTop(prompts[index + 1]) - offset); }
        int top = stripBottom - line - rule;
        fill(canvas, top, colors.background);
        drawLine(canvas, prompt, top, false);
        paint.setColor(colors.faint);
        canvas.drawRect(0, stripBottom - rule, getWidth(), stripBottom, paint);
    }

    private void drawLine(Canvas canvas, Line item, int y, boolean read) {
        int band = colors.bands[item.band];
        if (band != 0) { fill(canvas, y, band); }
        if (item.has(16)) { fill(canvas, y, colors.open); }
        else if (band == 0 && item.has(32)) { fill(canvas, y, colors.press); }
        if (item.has(4)) {
            paint.setColor(colors.faint);
            paint.setAlpha(128);
            canvas.drawRect(cell, y, cell + density, y + line, paint);
        }
        float gutter = cell * (1 + item.indent + (item.has(4) ? 2 : 0));
        float x = gutter + cell * item.columns;
        float base = y + baseline;
        long now = System.currentTimeMillis();
        paint.setColor(item.has(8) ? colors.mark : colors.tones[item.gutterTone]);
        if (read) { paint.setAlpha(115); }
        canvas.drawText(item.has(8) ? PULSE[(int) (now / 90 % 10)] : item.gutter, gutter, base, paint);
        if (item.has(8)) { nextTick = 90; }
        paint.setColor(colors.tones[item.tone]);
        if (read) { paint.setAlpha(115); }
        int from = 0;
        int column = 0;
        for (int i = 0; i < item.runs.length; i += 3) {
            int start = item.runs[i], end = item.runs[i + 1];
            segment(canvas, item, from, start, 0, x + column * cell, base);
            column += columns(item.text, from, start);
            segment(canvas, item, start, end, item.runs[i + 2], x + column * cell, base);
            column += columns(item.text, start, end);
            from = end;
        }
        segment(canvas, item, from, item.text.length(), 0, x + column * cell, base);
        paint.setColor(colors.faint);
        if (item.since != 0) {
            long seconds = (now - item.since) / 1000;
            if (seconds >= 5) {
                int end = item.text.length();
                while (end > 0 && item.text.charAt(end - 1) == ' ') { end--; }
                String elapsed = seconds < 60 ? seconds + ".0s" : seconds / 60 + "m " + seconds % 60 + "s";
                canvas.drawText((end == 0 ? "" : " · ") + elapsed, x + columns(item.text, 0, end) * cell, base, paint);
            }
            nextTick = Math.min(nextTick, 1000);
        }
    }

    private void fill(Canvas canvas, int y, int color) {
        paint.setColor(color);
        canvas.drawRect(0, y, getWidth(), y + line, paint);
    }

    private int columns(String text, int start, int end) {
        for (int i = start; i < end; i++) {
            if (text.charAt(i) >= 127 || text.charAt(i) < 32) { return cells(text.substring(start, end)); }
        }
        return end - start;
    }

    private void segment(Canvas canvas, Line item, int start, int end, int intent, float x, float y) {
        if (end <= start) { return; }
        paint.setFakeBoldText(item.has(1) || (intent & 2) != 0);
        boolean italic = item.has(2) || (intent & 1) != 0;
        if (italic) {
            canvas.save();
            canvas.translate(0, y);
            canvas.skew(-0.2f, 0);
            y = 0;
        }
        paint.setStrikeThruText((intent & 32) != 0);
        canvas.drawText(item.text, start, end, x, y, paint);
        paint.setFakeBoldText(false);
        if (italic) { canvas.restore(); }
        paint.setStrikeThruText(false);
    }
}
