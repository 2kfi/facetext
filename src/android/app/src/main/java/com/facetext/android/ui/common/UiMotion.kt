package com.facetext.android.ui.common

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer

/** Returns an interaction source + scale for pairing with clickable/Button. Interruptible spring. */
@Composable
fun rememberPressScale(
    pressedScale: Float = 0.97f,
    enabled: Boolean = true,
): Pair<MutableInteractionSource, Float> {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (enabled && pressed) pressedScale else 1f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioMediumBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "pressScale",
    )
    return interaction to scale
}

fun Modifier.pressScaleEffect(scale: Float): Modifier = graphicsLayer {
    scaleX = scale
    scaleY = scale
}

const val MOTION_SHORT = 180
const val MOTION_MEDIUM = 260
val MotionEasing = FastOutSlowInEasing
fun <T> motionTween(duration: Int = MOTION_MEDIUM) = tween<T>(durationMillis = duration, easing = MotionEasing)
