package com.facetext.android.ui.settings

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.facetext.android.ui.common.motionTween
import com.facetext.android.ui.common.pressScaleEffect
import com.facetext.android.ui.common.rememberPressScale
import com.facetext.android.ui.theme.FaceTextPalette
import com.facetext.android.ui.theme.ThemeMode

@Composable
fun SettingsScreen(
    username: String,
    serverLabel: String,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onBack: () -> Unit,
    onLogout: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    var videoOnly by remember { mutableStateOf(true) }
    var liveDrafts by remember { mutableStateOf(true) }

    Surface(modifier = Modifier.fillMaxSize(), color = cs.surfaceContainerLowest) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(cs.surfaceContainerLowest)
                    .padding(horizontal = 16.dp, vertical = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val (backInteraction, backScale) = rememberPressScale(pressedScale = 0.92f)
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .pressScaleEffect(backScale)
                        .clip(CircleShape)
                        .clickable(interactionSource = backInteraction, indication = null, onClick = onBack),
                    contentAlignment = Alignment.Center,
                ) { Text("←", color = cs.onSurface, style = MaterialTheme.typography.titleMedium) }
                Spacer(Modifier.width(8.dp))
                Text(
                    "Settings",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = cs.onSurface,
                    modifier = Modifier.weight(1f),
                )
                val modeLabel = when (themeMode) {
                    ThemeMode.Dark -> "DARK"
                    ThemeMode.Light -> "LIGHT"
                    ThemeMode.System -> "SYSTEM"
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(cs.surfaceContainer)
                        .border(1.dp, cs.outlineVariant, RoundedCornerShape(999.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(modeLabel, style = MaterialTheme.typography.labelSmall, color = cs.primary, letterSpacing = 0.5.sp)
                }
            }
            HorizontalDivider(color = cs.outlineVariant)

            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                // Identity card
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(cs.surfaceContainerLow)
                        .border(1.dp, cs.outlineVariant, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box {
                        Box(
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(cs.primaryContainer),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                username.firstOrNull()?.uppercase() ?: "?",
                                color = cs.onPrimaryContainer,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .size(12.dp)
                                .align(Alignment.BottomEnd)
                                .clip(CircleShape)
                                .background(FaceTextPalette.LiveGreen)
                                .border(2.dp, cs.surfaceContainerLow, CircleShape),
                        )
                    }
                    Spacer(Modifier.width(14.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(username, style = MaterialTheme.typography.titleMedium, color = cs.onSurface, fontWeight = FontWeight.SemiBold)
                        Text(
                            "@$username · $serverLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = cs.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text("›", color = cs.onSurfaceVariant, fontSize = 20.sp)
                }

                // Appearance
                SectionTitle("Appearance")
                CardBlock {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text("App theme", style = MaterialTheme.typography.labelLarge, color = cs.onSurface)
                        Spacer(Modifier.height(12.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(999.dp))
                                .background(cs.surfaceContainer)
                                .border(1.dp, cs.outlineVariant, RoundedCornerShape(999.dp))
                                .padding(4.dp),
                        ) {
                            ThemeOption("Dark", selected = themeMode == ThemeMode.Dark, modifier = Modifier.weight(1f)) { onThemeModeChange(ThemeMode.Dark) }
                            ThemeOption("Light", selected = themeMode == ThemeMode.Light, modifier = Modifier.weight(1f)) { onThemeModeChange(ThemeMode.Light) }
                            ThemeOption("System", selected = themeMode == ThemeMode.System, modifier = Modifier.weight(1f)) { onThemeModeChange(ThemeMode.System) }
                        }
                    }
                    HorizontalDivider(color = cs.outlineVariant)
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Chat theme", style = MaterialTheme.typography.labelLarge, color = cs.onSurface, modifier = Modifier.weight(1f))
                        Box(Modifier.size(14.dp).clip(CircleShape).background(FaceTextPalette.Berry))
                        Spacer(Modifier.width(8.dp))
                        Text("Berry", style = MaterialTheme.typography.bodyMedium, color = cs.onSurfaceVariant)
                    }
                }

                // Live Video Mode
                SectionTitle("Live Video Mode")
                CardBlock {
                    ToggleRow(
                        title = "Video-only (No mic)",
                        subtitle = "Audio tracks stay disabled",
                        checked = videoOnly,
                        onToggle = { videoOnly = !videoOnly },
                    )
                    HorizontalDivider(color = cs.outlineVariant)
                    ToggleRow(
                        title = "Live draft typing",
                        subtitle = "See text as peers type",
                        checked = liveDrafts,
                        onToggle = { liveDrafts = !liveDrafts },
                    )
                    HorizontalDivider(color = cs.outlineVariant)
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("RTC relay", style = MaterialTheme.typography.labelLarge, color = cs.onSurface, modifier = Modifier.weight(1f))
                        Text("/rtc/config · OK", style = MaterialTheme.typography.labelSmall, color = cs.primary, letterSpacing = 0.2.sp)
                    }
                }

                // Sign out
                val (logoutInteraction, logoutScale) = rememberPressScale(pressedScale = 0.98f)
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .pressScaleEffect(logoutScale)
                        .clip(RoundedCornerShape(999.dp))
                        .background(cs.errorContainer)
                        .clickable(interactionSource = logoutInteraction, indication = null, onClick = onLogout)
                        .padding(vertical = 16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Sign out", style = MaterialTheme.typography.labelLarge, color = cs.onErrorContainer, fontWeight = FontWeight.SemiBold)
                }
                Spacer(Modifier.height(8.dp))
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 4.dp))
}

@Composable
private fun CardBlock(content: @Composable () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(cs.surfaceContainerLow)
            .border(1.dp, cs.outlineVariant, RoundedCornerShape(16.dp)),
    ) { content() }
}

@Composable
private fun ThemeOption(label: String, selected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val bg by animateColorAsState(if (selected) cs.primary else Color.Transparent, motionTween(180), label = "themeOptBg")
    val fg by animateColorAsState(if (selected) cs.onPrimary else cs.onSurfaceVariant, motionTween(180), label = "themeOptFg")
    val (interaction, scale) = rememberPressScale(pressedScale = 0.97f)
    Box(
        modifier = modifier
            .pressScaleEffect(scale)
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .padding(vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

@Composable
private fun ToggleRow(title: String, subtitle: String, checked: Boolean, onToggle: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val trackColor by animateColorAsState(
        targetValue = if (checked) cs.primary else cs.surfaceContainerHighest,
        animationSpec = motionTween(180),
        label = "toggleTrack",
    )
    val thumbColor by animateColorAsState(
        targetValue = if (checked) cs.onPrimary else cs.outline,
        animationSpec = motionTween(180),
        label = "toggleThumb",
    )
    val thumbOffset by animateDpAsState(
        targetValue = if (checked) 20.dp else 0.dp,
        animationSpec = motionTween(180),
        label = "toggleThumbOffset",
    )
    val (interaction, scale) = rememberPressScale(pressedScale = 0.98f)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .pressScaleEffect(scale)
            .clickable(interactionSource = interaction, indication = null, onClick = onToggle)
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.labelLarge, color = cs.onSurface)
            Spacer(Modifier.height(4.dp))
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant)
        }
        Spacer(Modifier.width(16.dp))
        // Animated switch thumb (interruptible via animate*AsState).
        Box(
            modifier = Modifier
                .width(48.dp)
                .height(32.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(trackColor)
                .padding(4.dp),
        ) {
            Box(
                Modifier
                    .offset(x = thumbOffset)
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(thumbColor),
            )
        }
    }
}
