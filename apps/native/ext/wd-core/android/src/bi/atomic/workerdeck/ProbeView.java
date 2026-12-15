package bi.atomic.workerdeck;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.View;

public final class ProbeView extends View {
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF bounds = new RectF();
    private String text = "";

    public ProbeView(Context context) {
        super(context);
        float density = context.getResources().getDisplayMetrics().density;
        fill.setColor(Color.rgb(37, 99, 235));
        ink.setColor(Color.WHITE);
        ink.setTextSize(15 * density);
        ink.setTextAlign(Paint.Align.CENTER);
    }

    public void setText(String value) {
        text = value == null ? "" : value;
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float radius = 10 * getResources().getDisplayMetrics().density;
        bounds.set(0, 0, getWidth(), getHeight());
        canvas.drawRoundRect(bounds, radius, radius, fill);
        float baseline = getHeight() / 2f - (ink.descent() + ink.ascent()) / 2f;
        canvas.drawText(text, getWidth() / 2f, baseline, ink);
    }
}
