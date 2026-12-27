package com.gamefa.translator

import android.app.*
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.WindowManager
import android.widget.TextView
import org.json.JSONObject
import androidx.core.app.NotificationCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class CaptureService : Service() {
    companion object {
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA = "projection_data"
        private const val CHANNEL = "gamefa_capture"
        private const val NOTIFICATION_ID = 73
    }

    private var projection: MediaProjection? = null
    private var projectionCallback: MediaProjection.Callback? = null
    private var reader: ImageReader? = null
    private var display: VirtualDisplay? = null
    private var worker: Handler? = null
    private var thread: HandlerThread? = null
    private var lastFrameAt = 0L
    private val cache = ConcurrentHashMap<String, String>()
    private val pending = ConcurrentHashMap.newKeySet<String>()
    private val client = OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS).build()
    private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    private lateinit var wm: WindowManager
    private val overlays = mutableMapOf<String, TextView>()

    override fun onCreate() {
        super.onCreate()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        createChannel()
        startForeground(NOTIFICATION_ID, NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_search)
            .setContentTitle("GameFa فعال است")
            .setContentText("در حال تشخیص نوشته‌های بازی")
            .setOngoing(true).build())
        thread = HandlerThread("GameFaOCR").also { it.start() }
        worker = Handler(thread!!.looper)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val code = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: return START_NOT_STICKY
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_DATA)
        }
        if (data == null) { stopSelf(); return START_NOT_STICKY }
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projection = manager.getMediaProjection(code, data)
        projectionCallback = object : MediaProjection.Callback() {
            override fun onStop() { stopSelf() }
        }
        projection?.registerCallback(projectionCallback!!, worker!!)
        startCapture()
        return START_NOT_STICKY
    }

    private fun startCapture() {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)
        val width = metrics.widthPixels
        val height = metrics.heightPixels
        val density = metrics.densityDpi
        reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        reader?.setOnImageAvailableListener({ source ->
            val now = System.currentTimeMillis()
            if (now - lastFrameAt < 900) {
                source.acquireLatestImage()?.close()
                return@setOnImageAvailableListener
            }
            lastFrameAt = now
            val frame = source.acquireLatestImage() ?: return@setOnImageAvailableListener
            processImage(frame)
        }, worker)
        display = projection?.createVirtualDisplay("GameFaCapture", width, height, density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader?.surface, null, worker)
    }

    private fun processImage(image: Image) {
        val bitmap = try { ImageUtils.imageToBitmap(image) } finally { image.close() } ?: return
        val input = InputImage.fromBitmap(bitmap, 0)
        recognizer.process(input)
            .addOnSuccessListener { result ->
                worker?.post {
                    val seen = mutableSetOf<String>()
                    for (block in result.textBlocks) for (line in block.lines) {
                        val original = line.text.trim()
                        if (original.length < 2 || !original.any { it.isLetter() }) continue
                        val key = original.lowercase()
                        seen.add(key)
                        val bounds = line.boundingBox ?: continue
                        val translated = cache[key]
                        if (translated != null) {
                            showOverlay(key, translated, bounds.left, bounds.top, bounds.width(), bounds.height())
                        } else if (pending.add(key)) {
                            translateAsync(original) { value ->
                                pending.remove(key)
                                if (value.isNotBlank()) {
                                    cache[key] = value
                                    showOverlay(key, value, bounds.left, bounds.top, bounds.width(), bounds.height())
                                }
                            }
                        }
                    }
                    overlays.keys.filter { it !in seen }.forEach(::removeOverlay)
                }
                bitmap.recycle()
            }
            .addOnFailureListener { bitmap.recycle() }
    }

    private fun translateAsync(text: String, done: (String) -> Unit) {
        Thread {
            try {
                val q = URLEncoder.encode(text, "UTF-8")
                val url = "https://api.mymemory.translated.net/get?q=$q&langpair=en|fa"
                client.newCall(Request.Builder().url(url).build()).execute().use { response ->
                    val body = response.body?.string().orEmpty()
                    val translated = JSONObject(body).optJSONObject("responseData")?.optString("translatedText").orEmpty()
                    worker?.post { done(translated) }
                }
            } catch (_: Exception) { worker?.post { done("") } }
        }.start()
    }

    private fun showOverlay(key: String, text: String, x: Int, y: Int, w: Int, h: Int) {
        val view = overlays[key] ?: TextView(this).apply {
            setTextColor(0xFFFFFFFF.toInt()); setBackgroundColor(0xEE15191F.toInt())
            textSize = 13f; gravity = Gravity.CENTER; setPadding(4, 1, 4, 1)
        }.also { v ->
            val params = WindowManager.LayoutParams(200, 48, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT)
            params.gravity = Gravity.TOP or Gravity.START
            wm.addView(v, params); overlays[key] = v
        }
        view.text = text
        val params = view.layoutParams as WindowManager.LayoutParams
        params.x = x; params.y = y; params.width = w.coerceAtLeast(90); params.height = h.coerceAtLeast(34)
        wm.updateViewLayout(view, params)
    }

    private fun removeOverlay(key: String) {
        overlays.remove(key)?.let { try { wm.removeView(it) } catch (_: Exception) {} }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "GameFa screen translation", NotificationManager.IMPORTANCE_LOW))
        }
    }

    override fun onDestroy() {
        display?.release(); reader?.close()
        projectionCallback?.let { try { projection?.unregisterCallback(it) } catch (_: Exception) {} }
        projection?.stop()
        overlays.keys.toList().forEach(::removeOverlay)
        recognizer.close(); thread?.quitSafely()
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
}
