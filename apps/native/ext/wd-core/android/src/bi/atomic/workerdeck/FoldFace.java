package bi.atomic.workerdeck;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import java.util.StringTokenizer;

final class FoldFace {
    private static final ColorSpace P3 = ColorSpace.get(ColorSpace.Named.DISPLAY_P3);
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path shape = new Path();
    private final Matrix matrix = new Matrix();

    Bitmap render(String drawing, int pixels) {
        int margin = (int) Math.ceil(pixels * 6f / 32f);
        Bitmap bitmap = Bitmap.createBitmap(pixels + 2 * margin, pixels + 2 * margin, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.translate(margin, margin);
        canvas.scale(pixels / 32f, pixels / 32f);
        for (String line : drawing.split("\n")) {
            String[] fields = line.split(" ", line.startsWith("path ") ? 8 : 0);
            switch (fields[0]) {
                case "face":
                    float opacity = number(fields, 1);
                    if (opacity < 1) { canvas.saveLayerAlpha(null, Math.round(255 * opacity)); }
                    break;
                case "push":
                    canvas.save();
                    matrix.setValues(new float[]{
                        number(fields, 1), number(fields, 3), number(fields, 5),
                        number(fields, 2), number(fields, 4), number(fields, 6), 0, 0, 1
                    });
                    canvas.concat(matrix);
                    if (fields.length > 7) {
                        shape.rewind();
                        for (int i = 8; i < fields.length; i += 6) { rect(fields, i); }
                        canvas.clipPath(shape);
                    }
                    break;
                case "pop": canvas.restore(); break;
                case "rect":
                    shape.rewind();
                    rect(fields, 1);
                    draw(canvas, fields, 6);
                    break;
                case "path":
                    shape.rewind();
                    path(fields[7]);
                    draw(canvas, fields, 1);
                    break;
            }
        }
        canvas.restoreToCount(1);
        return bitmap;
    }

    private static float number(String[] fields, int index) { return Float.parseFloat(fields[index]); }

    private void rect(String[] fields, int start) {
        float x = number(fields, start), y = number(fields, start + 1);
        float w = number(fields, start + 2), h = number(fields, start + 3);
        float r = Math.min(number(fields, start + 4), Math.min(w, h) / 2);
        shape.addRoundRect(x, y, x + w, y + h, r, r, Path.Direction.CW);
    }

    private static float coordinate(StringTokenizer tokens) {
        String next = tokens.nextToken();
        return Float.parseFloat(next.equals(" ") ? tokens.nextToken() : next);
    }

    private void path(String d) {
        StringTokenizer tokens = new StringTokenizer(d, "MLQZ ", true);
        while (tokens.hasMoreTokens()) {
            switch (tokens.nextToken()) {
                case "M": shape.moveTo(coordinate(tokens), coordinate(tokens)); break;
                case "L": shape.lineTo(coordinate(tokens), coordinate(tokens)); break;
                case "Q": shape.quadTo(coordinate(tokens), coordinate(tokens), coordinate(tokens), coordinate(tokens)); break;
                case "Z": shape.close(); break;
            }
        }
    }

    private static int color(String hex, float alpha) {
        int argb = Integer.parseUnsignedInt(hex, 16);
        return Color.valueOf(Color.red(argb) / 255f, Color.green(argb) / 255f, Color.blue(argb) / 255f,
            Color.alpha(argb) / 255f * alpha, P3).toArgb();
    }

    private void draw(Canvas canvas, String[] fields, int start) {
        float alpha = number(fields, start + 5);
        if (!fields[start].equals("-")) {
            paint.setColor(color(fields[start], alpha));
            paint.setStyle(Paint.Style.FILL);
            canvas.drawPath(shape, paint);
        }
        if (!fields[start + 1].equals("-")) {
            paint.setColor(color(fields[start + 1], alpha));
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(number(fields, start + 2));
            paint.setStrokeCap(fields[start + 3].equals("1") ? Paint.Cap.ROUND : Paint.Cap.BUTT);
            paint.setStrokeJoin(fields[start + 4].equals("1") ? Paint.Join.ROUND : Paint.Join.MITER);
            canvas.drawPath(shape, paint);
        }
    }
}
