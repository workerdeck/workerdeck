package bi.atomic.workerdeck;

import android.animation.ValueAnimator;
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
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

import bi.atomic.workerdeck.TranscriptSnapshot.Ink;
import bi.atomic.workerdeck.TranscriptSnapshot.Layout;
import bi.atomic.workerdeck.TranscriptSnapshot.Line;
import bi.atomic.workerdeck.TranscriptSnapshot.Lines;
import bi.atomic.workerdeck.TranscriptSnapshot.Rail;
import bi.atomic.workerdeck.TranscriptSnapshot.RailHit;

public final class TranscriptView extends View {
    static native long faceGeneration(int handle);
    static native byte[] facePicture(int handle, String key);
    static native String faceOps(int handle, String key, int size, int dark);
    static native int identity(int hue, int dark, int role);
    private static native int cells(String text);
    private static native void railSize(int handle, long id, double height);
    private static native void railHit(int handle, long id, long token, double x, double y, double width, double slop);
    private static native long railBand(double height, double total, double offset);
    private static native double scrubOffset(double fraction, double total, double height);
    private static native void pin(int handle, int row);
    private static native void press(int handle, int row, int index);
    private static native void menu(int handle, long id, long token, int row, String key);
    static native void react(int handle, long epoch, String kind, String id, String emoji);
    static native void background(int handle, long epoch, String callId);
    static native void image(int handle, Object request, String tool, long seq, long part, String path);
    private static native void metrics(int handle, double cell, double line, double width, double fontSize);
    private static native void visible(int handle, int first, int last);

    private static final String[] PULSE = {"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"};
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final float density, cell, baseline;
    private final int line;
    private final TerminalPalette light, night;
    private final RowMarks marks;
    private ScrubberRail scrubber;
    private long binding, probe;
    private int railHeight;
    private boolean touchingRail, draggingRail, tappingRail;
    private float railStart, railX;
    private final SpeakerTiles tiles;
    private TerminalPalette colors;
    private final GestureDetector gestures;
    private final TranscriptMenu rowMenu;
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
    private int promptLead;
    private long revealed, nextTick;
    private final Runnable tick = this::invalidate;

    public TranscriptView(Context context, String theme, String tones, String bands, String markNames) throws JSONException {
        super(context);
        JSONObject vars = new JSONObject(theme).getJSONObject("cssVars");
        String[] names = tones.split("\n"), fills = bands.split("\n");
        light = new TerminalPalette(vars.getJSONObject("light"), names, fills, false);
        night = new TerminalPalette(vars.getJSONObject("dark"), names, fills, true);
        colors = light;
        density = getResources().getDisplayMetrics().density;
        paint.setTypeface(Typeface.MONOSPACE);
        paint.setTextSize(12 * density);
        marks = new RowMarks(markNames, paint.getTextSize() - density);
        tiles = new SpeakerTiles(density);
        cell = paint.measureText("0");
        line = Math.max(Math.round(17 * density), (int) Math.ceil(paint.getFontSpacing()));
        baseline = (line - paint.ascent() - paint.descent()) / 2;
        scroller = new OverScroller(context);
        gestures = new GestureDetector(context, new Gestures());
        rowMenu = new TranscriptMenu(this, density);
    }

    public Object bind(int session, long id) {
        rowMenu.reset();
        binding = id;
        scrubber = new ScrubberRail(density);
        railHeight = 0;
        cancelRail();
        handle = session;
        tiles.bind(session, this::invalidate);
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

        public void rail(byte[] bytes) {
            Rail rail = new Rail(new TranscriptSnapshot(bytes));
            main.post(() -> {
                if (sink != this) { return; }
                scrubber.rail = rail;
                invalidate();
            });
        }

        public void railHit(byte[] bytes) {
            RailHit hit = new RailHit(new TranscriptSnapshot(bytes));
            main.post(() -> {
                if (sink != this || hit.token != probe) { return; }
                if (tappingRail) {
                    tappingRail = false;
                    if (hit.row == -1) { jump(bottom()); }
                    else if (hit.row >= 0 && hit.row < layout.keys.length) { jump(contentTop(hit.row)); }
                    else { scrub(scrubber.finger); }
                } else if (touchingRail) {
                    scrubber.hit = hit.row == -2 ? null : hit;
                    invalidate();
                }
            });
        }

        public void menu(byte[] bytes) {
            try {
                JSONObject payload = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                main.post(() -> {
                    if (sink == this && isAttachedToWindow()) { rowMenu.show(handle, colors, payload); }
                });
            } catch (JSONException ignored) {}
        }

        public void faces() {
            main.post(() -> {
                if (sink == this) { invalidate(); }
            });
        }

        public void pinned(byte[] bytes) {
            Lines response = new Lines(new TranscriptSnapshot(bytes));
            main.post(() -> {
                if (sink != this || response.start != requested) { return; }
                Line[] row = response.at(requested);
                if (row != null && row.length > 0) {
                    rememberPrompt(row);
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
            rowMenu.reshaped(pair);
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
        if (handle != 0 && textWidth() > 2 * cell) {
            metrics(handle, cell / density, line / density, Math.floor((textWidth() - 2 * cell) / density), paint.getTextSize() / density);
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
        rowMenu.reset();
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

    private int textWidth() { return getWidth() - Math.round(ScrubberRail.WIDTH * density); }

    private int viewport() { return Math.max(1, getHeight() - inset - keyboard); }

    private int bottom() {
        return layout == null ? 0 : Math.max(0, layout.offsets[layout.keys.length] - viewport());
    }

    private void position(int y) {
        offset = Math.max(0, Math.min(bottom(), y));
        if (layout != null && layout.keys.length > 0 && getHeight() > 0) {
            if (railHeight != viewport()) {
                railHeight = viewport();
                railSize(handle, binding, railHeight / density);
            }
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
        private Sink pressedSink;
        private String pressedKey;

        private int hit(float y) {
            if (first < 0 || y < 0 || y >= viewport() || (sticky >= 0 && y < stripBottom)) { return -1; }
            int point = offset + (int) y;
            return point < layout.offsets[layout.keys.length] ? layout.row(point) : -1;
        }

        @Override public boolean onDown(MotionEvent e) {
            start = offset;
            pressedSink = sink;
            int row = hit(e.getY());
            pressedKey = row < 0 ? null : layout.keys[row];
            moving = !scroller.isFinished();
            scroller.forceFinished(true);
            return true;
        }

        @Override public void onLongPress(MotionEvent event) {
            if (moving || offset != start || sink != pressedSink || !isAttachedToWindow()) { return; }
            int row = hit(event.getY());
            if (row < 0 || !layout.keys[row].equals(pressedKey)) { return; }
            int y = offset + (int) event.getY();
            Line[] plan = lines.at(row);
            if (plan == null || plan.length == 0) { return; }
            int index = Math.max(0, Math.min(plan.length - 1, (y - contentTop(row)) / line));
            long token = rowMenu.ask(row, pressedKey, index, event.getX(), event.getY());
            menu(handle, binding, token, row, pressedKey);
        }

        @Override public boolean onSingleTapUp(MotionEvent event) {
            dismissKeyboard();
            if (moving || offset != start || first < 0 || event.getY() >= viewport()) { return true; }
            if (sticky >= 0 && event.getY() < stripBottom) {
                jump(contentTop(sticky));
                return true;
            }
            int row = hit(event.getY());
            if (row < 0) { return true; }
            int y = offset + (int) event.getY();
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

    private void jump(int y) {
        position(y);
        pinned = offset == bottom();
    }

    private void scrub(float y) {
        int total = layout.offsets[layout.keys.length];
        jump((int) Math.round(scrubOffset(y / viewport(), total, viewport())));
    }

    private void cancelRail() {
        probe++;
        touchingRail = draggingRail = tappingRail = false;
        if (scrubber != null) { scrubber.hit = null; }
    }

    private boolean railTouch(MotionEvent event) {
        float x = event.getX(), y = event.getY();
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            cancelRail();
            if (first < 0 || !scrubber.ready(viewport()) || x < getWidth() - 28 * density || y >= viewport()) { return false; }
            scroller.forceFinished(true);
            touchingRail = true;
            railStart = y;
            getParent().requestDisallowInterceptTouchEvent(true);
        }
        if (!touchingRail) { return false; }
        if (action == MotionEvent.ACTION_CANCEL || action == MotionEvent.ACTION_POINTER_DOWN) {
            cancelRail();
            invalidate();
            return true;
        }
        if (Math.abs(y - railStart) >= 3 * density) { draggingRail = true; }
        if (draggingRail) { scrub(y); }
        if (action == MotionEvent.ACTION_UP) {
            touchingRail = false;
            scrubber.hit = null;
            invalidate();
            if (draggingRail) { cancelRail(); return true; }
            tappingRail = true;
        } else if (action == MotionEvent.ACTION_MOVE && Math.abs(y - scrubber.finger) < 2 * density && Math.abs(x - railX) < density) {
            return true;
        }
        railX = x;
        scrubber.finger = y;
        railHit(handle, binding, ++probe, (x - textWidth()) / density, y / density, ScrubberRail.WIDTH, 8);
        return true;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) { rowMenu.reset(); }
        if (railTouch(event)) { return true; }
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

    Line[] selectionLines(int row, String key) {
        if (layout == null || row >= layout.keys.length || !layout.keys[row].equals(key)) { return null; }
        return lines.at(row);
    }

    private int contentTop(int row) {
        return layout.contentTop(row, line);
    }

    @Override protected void onDraw(Canvas canvas) {
        main.removeCallbacks(tick);
        nextTick = Long.MAX_VALUE;
        if (layout == null || lines == null || first < 0) { return; }
        tiles.begin(handle, colors == night);
        canvas.clipRect(0, 0, getWidth(), viewport());
        canvas.save();
        canvas.clipRect(0, 0, textWidth(), viewport());
        for (int row = first; row <= last; row++) {
            Line[] plan = lines.at(row);
            if (plan == null) { continue; }
            int top = contentTop(row) - offset;
            int start = Math.max(0, -top / line);
            for (int i = start; i < plan.length && top + i * line < viewport(); i++) {
                drawLine(canvas, plan[i], top + i * line, row < layout.recap, false);
            }
            int height = lines.imageHeights[row - lines.start];
            if (height == 0) { continue; }
            for (int i = Math.max(0, start - height + 1); i < plan.length && top + i * line < viewport(); i++) {
                Line item = plan[i];
                if (item.image == null || i + item.image.lines <= start) { continue; }
                float x = cell * (1 + item.indent + item.columns + (item.has(4) ? 2 : 0));
                paint.setColor(colors.dim);
                images.draw(canvas, item.image, x, top + i * line, textWidth() - x - cell, item.image.lines * line, baseline, paint);
            }
        }
        drawSticky(canvas);
        canvas.restore();
        int total = layout.offsets[layout.keys.length];
        long band = railBand(viewport() / density, total / density, offset / density);
        if (scrubber.draw(canvas, colors, getWidth(), viewport(), band)) { nextTick = Math.min(nextTick, 33); }
        if (nextTick != Long.MAX_VALUE) { main.postDelayed(tick, nextTick); }
    }

    private void rememberPrompt(Line[] row) {
        promptLead = Line.firstBody(row);
        prompt = row[promptLead];
    }

    private void drawSticky(Canvas canvas) {
        sticky = -1;
        int index = layout.promptIndex(first, offset, line);
        if (index < 0) { return; }
        int row = layout.prompts[index];
        Line[] held = lines.at(row);
        if (requested != row) {
            requested = row;
            prompt = null;
            if (held == null) { pin(handle, row); }
        }
        if (held != null && held.length > 0) { rememberPrompt(held); }
        if (prompt == null) { return; }
        int rule = Math.round(density);
        stripBottom = layout.stripBottom(index, offset, promptLead, line, rule);
        if (stripBottom == 0) { return; }
        sticky = row;
        int top = stripBottom - line - rule;
        fill(canvas, top, colors.background);
        drawLine(canvas, prompt, top, false, true);
        paint.setColor(colors.faint);
        canvas.drawRect(0, stripBottom - rule, getWidth(), stripBottom, paint);
    }

    private void drawLine(Canvas canvas, Line item, int y, boolean read, boolean strip) {
        int band = colors.band(item.band, item.hue);
        if (band != 0) { fill(canvas, y, band); }
        if (!strip) {
            if (item.has(16)) { fill(canvas, y, colors.open); }
            else if (band == 0 && item.has(32)) { fill(canvas, y, colors.press); }
        }
        if (item.has(4)) {
            paint.setColor(colors.faint);
            paint.setAlpha(128);
            canvas.drawRect(cell, y, cell + density, y + line, paint);
        }
        float gutter = cell * (1 + item.indent + (item.has(4) ? 2 : 0));
        float x = gutter + cell * item.columns;
        float base = y + baseline;
        long now = System.currentTimeMillis();
        float center = y + line / 2f;
        String mark = marks.name(item.mark);
        boolean todo = mark.startsWith("todo-");
        if (todo) {
            marks.draw(canvas, mark, x + cell / 2, center, faded(colors.tones[item.tone], read));
            mark = item.gutter.isEmpty() ? "none" : "result";
        }
        drawGutter(canvas, item, mark, gutter, x, center, base, read);
        drawText(canvas, item, x, center, base, read, todo);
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

    private static int faded(int color, boolean read) {
        return read ? (color & 0xffffff) | (115 << 24) : color;
    }

    private void drawGutter(Canvas canvas, Line item, String mark, float left, float right, float y, float base, boolean read) {
        float center = (left + right) / 2;
        if (!item.face.isEmpty()) {
            int hue = item.hue < 360 ? item.hue : 128;
            for (Ink ink : item.inks) {
                if (ink.kind != 1) { hue = ink.value; break; }
            }
            tiles.draw(canvas, colors, item.face, item.text, 0, item.text.length(), hue, center, y, false, read);
            return;
        }
        int color = colors.tones[item.gutterTone];
        if (mark.equals("prompt") && item.hue < 360) { color = colors.name(item.hue); }
        if (mark.equals("tool-running") || item.has(8)) { color = colors.mark; }
        if (!mark.equals("none")) {
            if (marks.draw(canvas, mark, center, y, faded(color, read))) { nextTick = Math.min(nextTick, 33); }
            return;
        }
        boolean pulse = item.has(8) && ValueAnimator.areAnimatorsEnabled();
        if (pulse) { nextTick = Math.min(nextTick, 90); }
        String glyph = pulse ? PULSE[(int) (System.currentTimeMillis() / 90 % 10)] : item.gutter;
        if (glyph.isEmpty()) { return; }
        paint.setColor(faded(color, read));
        canvas.drawText(glyph, item.role == 2 ? center - paint.measureText(glyph) / 2 : left, base, paint);
    }

    private void drawText(Canvas canvas, Line item, float x, float center, float base, boolean read, boolean todo) {
        int style = 0, color = 0;
        int from = todo && !item.text.isEmpty() ? item.text.offsetByCodePoints(0, 1) : 0;
        if (from > 0) { x += cell; }
        while (from < item.text.length()) {
            int end = item.text.length(), intent = 0, tone = colors.tones[item.tone];
            String glyph = null;
            while (style < item.runs.length && item.runs[style + 1] <= from) { style += 3; }
            if (style < item.runs.length) {
                if (item.runs[style] > from) { end = item.runs[style]; }
                else {
                    end = item.runs[style + 1];
                    intent = item.runs[style + 2];
                }
            }
            while (color < item.inks.length && item.inks[color].end <= from) { color++; }
            if (color < item.inks.length) {
                Ink ink = item.inks[color];
                if (ink.start > from) { end = Math.min(end, ink.start); }
                else {
                    end = Math.min(end, ink.end);
                    tone = ink.kind == 1 ? colors.tones[ink.value] : colors.name(ink.value);
                    glyph = ink.glyph;
                    if (ink.start == from && !ink.face.isEmpty()) {
                        tiles.draw(canvas, colors, ink.face, item.text, from, ink.end, ink.value, x - cell, center, true, read);
                    }
                }
            }
            paint.setColor(faded(tone, read));
            if (glyph != null) { canvas.drawText(glyph, x, base, paint); }
            else { segment(canvas, item, from, end, intent, x, base); }
            if (end < item.text.length()) { x += columns(item.text, from, end) * cell; }
            from = end;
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
