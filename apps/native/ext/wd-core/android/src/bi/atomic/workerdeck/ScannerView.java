package bi.atomic.workerdeck;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;
import android.view.TextureView;
import java.nio.ByteBuffer;
import java.util.Arrays;

public final class ScannerView extends TextureView implements TextureView.SurfaceTextureListener {
    private static final int TARGET_AREA = 1280 * 720;

    private static native void frame(long id, byte[] luma, int width, int height);

    private static native void failed(long id, String reason);

    private final long id;
    private boolean wanted;
    private HandlerThread thread;
    private Handler handler;
    private CameraDevice camera;
    private CameraCaptureSession capture;
    private ImageReader reader;
    private Size size;

    public ScannerView(Context context, long id) {
        super(context);
        this.id = id;
        setSurfaceTextureListener(this);
    }

    public void start() {
        post(() -> {
            wanted = true;
            if (isAvailable()) {
                open();
            }
        });
    }

    public void release() {
        post(() -> {
            wanted = false;
            close();
        });
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
        if (wanted) {
            open();
        }
    }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) {
        fill();
    }

    @Override
    public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
        close();
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(SurfaceTexture texture) {}

    private void open() {
        if (camera != null) {
            return;
        }
        CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
        try {
            String chosen = null;
            StreamConfigurationMap map = null;
            for (String candidate : manager.getCameraIdList()) {
                CameraCharacteristics traits = manager.getCameraCharacteristics(candidate);
                Integer facing = traits.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    chosen = candidate;
                    map = traits.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                    break;
                }
            }
            if (chosen == null || map == null) {
                failed(id, "unavailable");
                return;
            }
            size = pick(map.getOutputSizes(ImageFormat.YUV_420_888));
            thread = new HandlerThread("wd-scanner");
            thread.start();
            handler = new Handler(thread.getLooper());
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::read, handler);
            manager.openCamera(chosen, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice device) {
                    post(() -> begin(device));
                }

                @Override
                public void onDisconnected(CameraDevice device) {
                    device.close();
                }

                @Override
                public void onError(CameraDevice device, int error) {
                    device.close();
                    failed(id, "unavailable");
                }
            }, handler);
        } catch (SecurityException e) {
            close();
            failed(id, "denied");
        } catch (CameraAccessException | RuntimeException e) {
            close();
            failed(id, "unavailable");
        }
    }

    private void begin(CameraDevice device) {
        if (!wanted || reader == null || !isAvailable()) {
            device.close();
            return;
        }
        camera = device;
        SurfaceTexture texture = getSurfaceTexture();
        texture.setDefaultBufferSize(size.getWidth(), size.getHeight());
        fill();
        Surface preview = new Surface(texture);
        Surface frames = reader.getSurface();
        try {
            device.createCaptureSession(Arrays.asList(preview, frames), new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession session) {
                    if (camera != device) {
                        session.close();
                        return;
                    }
                    capture = session;
                    try {
                        CaptureRequest.Builder request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        request.addTarget(preview);
                        request.addTarget(frames);
                        request.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                        session.setRepeatingRequest(request.build(), null, handler);
                    } catch (CameraAccessException | RuntimeException e) {
                        failed(id, "unavailable");
                    }
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession session) {
                    failed(id, "unavailable");
                }
            }, handler);
        } catch (CameraAccessException | RuntimeException e) {
            failed(id, "unavailable");
        }
    }

    private void read(ImageReader source) {
        Image image = source.acquireLatestImage();
        if (image == null) {
            return;
        }
        try {
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int width = image.getWidth();
            int height = image.getHeight();
            int stride = plane.getRowStride();
            byte[] luma = new byte[width * height];
            if (stride == width) {
                buffer.get(luma, 0, width * height);
            } else {
                for (int row = 0; row < height; row++) {
                    buffer.position(row * stride);
                    buffer.get(luma, row * width, width);
                }
            }
            frame(id, luma, width, height);
        } finally {
            image.close();
        }
    }

    // The buffer arrives stretched over the view, already turned upright for a portrait screen; scale it back to fill.
    private void fill() {
        if (size == null || getWidth() == 0 || getHeight() == 0) {
            return;
        }
        float viewWidth = getWidth();
        float viewHeight = getHeight();
        float contentWidth = size.getHeight();
        float contentHeight = size.getWidth();
        float scale = Math.max(viewWidth / contentWidth, viewHeight / contentHeight);
        Matrix matrix = new Matrix();
        matrix.setScale(contentWidth * scale / viewWidth, contentHeight * scale / viewHeight, viewWidth / 2, viewHeight / 2);
        setTransform(matrix);
    }

    private static Size pick(Size[] sizes) {
        Size best = sizes[0];
        for (Size candidate : sizes) {
            long gap = Math.abs((long) candidate.getWidth() * candidate.getHeight() - TARGET_AREA);
            long bestGap = Math.abs((long) best.getWidth() * best.getHeight() - TARGET_AREA);
            if (gap < bestGap) {
                best = candidate;
            }
        }
        return best;
    }

    private void close() {
        if (capture != null) {
            capture.close();
            capture = null;
        }
        if (camera != null) {
            camera.close();
            camera = null;
        }
        if (reader != null) {
            reader.close();
            reader = null;
        }
        if (thread != null) {
            thread.quitSafely();
            thread = null;
            handler = null;
        }
    }
}
