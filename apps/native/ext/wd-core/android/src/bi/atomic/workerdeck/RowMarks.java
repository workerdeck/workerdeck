package bi.atomic.workerdeck;

import android.animation.ValueAnimator;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.SystemClock;

final class RowMarks {
    private static final Path CHEVRON = path(4.25f, 2.5f, 7.75f, 6, 4.25f, 9.5f);
    private static final Path RAYS = path(6, 1.5f, 6, 10.5f);
    private static final Path DIAMOND = path(6, 1.6f, 10.4f, 6, 6, 10.4f, 1.6f, 6);
    private static final Path CROSS = path(3, 3, 9, 9);
    private static final Path RESULT = path(2.75f, 1, 2.75f, 5.25f);
    private static final Path SHELL = path(2, 3.25f, 5, 6, 2, 8.75f);
    private static final Path PEER = path(1.75f, 2.5f, 1.75f, 9.5f);
    private static final Path TRIANGLE = path(6, 2, 10.5f, 9.75f, 1.5f, 9.75f);
    private static final Path FOLD = path(3, 2.25f, 6, 4.75f, 9, 2.25f);
    private static final Path FILE = path(6, 1.5f, 6, 7.5f);
    private static final Path CHECK = path(4.25f, 6.1f, 5.5f, 7.4f, 7.9f, 4.7f);
    private static final DashPathEffect[] DASH = new DashPathEffect[33];

    static {
        RAYS.addPath(path(2.1f, 3.75f, 9.9f, 8.25f));
        RAYS.addPath(path(9.9f, 3.75f, 2.1f, 8.25f));
        DIAMOND.close();
        CROSS.addPath(path(9, 3, 3, 9));
        RESULT.arcTo(2.75f, 3.25f, 6.75f, 7.25f, 180, -90, false);
        RESULT.lineTo(10.5f, 7.25f);
        SHELL.addPath(path(6.5f, 9.25f, 10.25f, 9.25f));
        PEER.addPath(path(4.5f, 6, 10.5f, 6));
        PEER.addPath(path(8, 3.5f, 10.5f, 6, 8, 8.5f));
        TRIANGLE.close();
        FOLD.addPath(path(3, 9.75f, 6, 7.25f, 9, 9.75f));
        FILE.addPath(path(3.5f, 5.25f, 6, 7.75f, 8.5f, 5.25f));
        FILE.addPath(path(2.5f, 10.25f, 9.5f, 10.25f));
        float length = 4 * (float) Math.hypot(4.4, 4.4);
        float[] intervals = {length * 0.3f, length * 0.7f};
        for (int i = 0; i < DASH.length; i++) { DASH[i] = new DashPathEffect(intervals, -length * i / DASH.length); }
    }

    private static Path path(float... points) {
        Path path = new Path();
        path.moveTo(points[0], points[1]);
        for (int i = 2; i < points.length; i += 2) { path.lineTo(points[i], points[i + 1]); }
        return path;
    }

    private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final String[] names;
    private final float scale;

    RowMarks(String marks, float size) {
        names = marks.split("\n");
        scale = size / 12;
        ink.setStrokeCap(Paint.Cap.ROUND);
        ink.setStrokeJoin(Paint.Join.ROUND);
    }

    String name(int index) { return index < names.length ? names[index] : "none"; }

    boolean draw(Canvas canvas, String name, float x, float y, int color) {
        boolean running = name.equals("tool-running");
        boolean breathe = name.equals("thinking-live") || name.equals("fold-pending");
        boolean moving = (running || breathe) && ValueAnimator.areAnimatorsEnabled();
        long time = moving ? SystemClock.uptimeMillis() : 0;
        canvas.save();
        canvas.translate(x, y);
        canvas.scale(scale, scale);
        canvas.translate(-6, -6);
        ink.setStyle(Paint.Style.STROKE);
        ink.setColor(color);
        if (breathe && moving) {
            double phase = time % 1600 * Math.PI / 800;
            ink.setAlpha((int) Math.round(Color.alpha(color) * (0.675 + 0.325 * Math.cos(phase))));
        }
        switch (name) {
            case "prompt": stroke(canvas, CHEVRON, 1.75f); break;
            case "brief": stroke(canvas, CHEVRON, 1.5f); break;
            case "thinking": case "thinking-live": stroke(canvas, RAYS, 1.25f); break;
            case "text":
                ink.setStyle(Paint.Style.FILL);
                canvas.drawCircle(6, 6, 3.25f, ink);
                break;
            case "tool-waiting": stroke(canvas, DIAMOND, 1.5f); break;
            case "tool-running":
                ink.setAlpha(Math.round(Color.alpha(color) * 0.3f));
                stroke(canvas, DIAMOND, 1.5f);
                ink.setColor(color);
                ink.setPathEffect(DASH[(int) (time % 1100 * DASH.length / 1100)]);
                stroke(canvas, DIAMOND, 1.5f);
                ink.setPathEffect(null);
                break;
            case "tool-done":
                ink.setStyle(Paint.Style.FILL_AND_STROKE);
                stroke(canvas, DIAMOND, 1);
                break;
            case "tool-failed": stroke(canvas, CROSS, 1.75f); break;
            case "result": stroke(canvas, RESULT, 1.25f); break;
            case "shell": stroke(canvas, SHELL, 1.5f); break;
            case "peer-out": canvas.scale(-1, 1, 6, 6); stroke(canvas, PEER, 1.5f); break;
            case "peer-in": stroke(canvas, PEER, 1.5f); break;
            case "notice":
                ink.setStyle(Paint.Style.FILL_AND_STROKE);
                stroke(canvas, TRIANGLE, 1.5f);
                break;
            case "fold": case "fold-pending": stroke(canvas, FOLD, 1.25f); break;
            case "file": stroke(canvas, FILE, 1.5f); break;
            case "todo-pending": case "todo-in_progress": case "todo-completed":
                ink.setStrokeWidth(1.25f);
                canvas.drawRoundRect(2.25f, 2.25f, 9.75f, 9.75f, 1.5f, 1.5f, ink);
                if (name.equals("todo-completed")) { stroke(canvas, CHECK, 1.25f); }
                if (name.equals("todo-in_progress")) {
                    ink.setStyle(Paint.Style.FILL);
                    canvas.clipRect(2, 2, 6, 10);
                    canvas.drawRoundRect(2.25f, 2.25f, 9.75f, 9.75f, 1.5f, 1.5f, ink);
                }
                break;
        }
        canvas.restore();
        return moving;
    }

    private void stroke(Canvas canvas, Path path, float width) {
        ink.setStrokeWidth(width);
        canvas.drawPath(path, ink);
    }
}
