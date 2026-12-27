package com.gamefa.translator

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    private val requestCapture = 4102
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 48, 36, 36)
            setBackgroundColor(0xFF101820.toInt())
        }
        val title = TextView(this).apply {
            text = "GameFa\\nمترجم زنده بازی"
            textSize = 26f
            setTextColor(0xFFFFFFFF.toInt())
        }
        status = TextView(this).apply {
            text = "برای شروع، مجوزهای لازم را فعال کن."
            textSize = 15f
            setTextColor(0xFFD8E2E8.toInt())
            setPadding(0, 28, 0, 28)
        }
        val overlay = Button(this).apply {
            text = "فعال‌سازی نمایش روی برنامه‌ها"
            setOnClickListener {
                if (!Settings.canDrawOverlays(this@MainActivity)) {
                    startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
                } else status.text = "مجوز نمایش روی برنامه‌ها فعال است."
            }
        }
        val start = Button(this).apply {
            text = "شروع ترجمه صفحه"
            setOnClickListener { requestScreenCapture() }
        }
        val stop = Button(this).apply {
            text = "توقف ترجمه"
            setOnClickListener { stopService(Intent(this@MainActivity, CaptureService::class.java)); status.text = "ترجمه متوقف شد." }
        }
        layout.addView(title); layout.addView(status); layout.addView(overlay); layout.addView(start); layout.addView(stop)
        setContentView(layout)
    }

    private fun requestScreenCapture() {
        if (!Settings.canDrawOverlays(this)) {
            status.text = "ابتدا مجوز نمایش روی برنامه‌ها را فعال کن."
            return
        }
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        startActivityForResult(manager.createScreenCaptureIntent(), requestCapture)
    }

    @Deprecated("Deprecated API retained for compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == requestCapture && resultCode == Activity.RESULT_OK && data != null) {
            val service = Intent(this, CaptureService::class.java).apply {
                putExtra(CaptureService.EXTRA_RESULT_CODE, resultCode)
                putExtra(CaptureService.EXTRA_DATA, data)
            }
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(service) else startService(service)
            status.text = "ترجمه فعال شد. برای توقف به GameFa برگرد."
        }
    }
}
