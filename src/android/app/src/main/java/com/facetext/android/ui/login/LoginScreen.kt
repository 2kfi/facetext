package com.facetext.android.ui.login

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.facetext.android.R
import com.facetext.android.ui.common.pressScaleEffect
import com.facetext.android.ui.common.rememberPressScale

@Composable
fun LoginScreen(viewModel: LoginViewModel) {
    val state by viewModel.state.collectAsState()
    val cs = MaterialTheme.colorScheme

    Surface(modifier = Modifier.fillMaxSize(), color = cs.surfaceContainerLowest) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 32.dp)
                .imePadding(),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Spacer(Modifier.height(24.dp))

            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(cs.primary),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("▶", color = cs.onPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(16.dp))
                Text(
                    text = stringResource(R.string.app_name),
                    style = MaterialTheme.typography.headlineLarge,
                    fontWeight = FontWeight.Bold,
                    color = cs.onSurface,
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.login_tagline),
                    style = MaterialTheme.typography.bodyMedium,
                    color = cs.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }

            Column(modifier = Modifier.fillMaxWidth().padding(vertical = 24.dp)) {
                if (state.restoringSession) {
                    Text(
                        text = stringResource(R.string.login_restoring),
                        style = MaterialTheme.typography.bodyMedium,
                        color = cs.onSurfaceVariant,
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    )
                } else if (state.user != null) {
                    Text(
                        text = stringResource(R.string.login_signed_in_as, state.user?.username ?: ""),
                        style = MaterialTheme.typography.bodyLarge,
                        color = cs.onSurface,
                    )
                    Spacer(Modifier.height(16.dp))
                    TextButton(onClick = viewModel::logout) { Text(stringResource(R.string.logout)) }
                } else {
                    Text(
                        text = stringResource(R.string.login_username),
                        style = MaterialTheme.typography.labelLarge,
                        color = cs.onSurface,
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = state.username,
                        onValueChange = viewModel::onUsernameChange,
                        placeholder = { Text(stringResource(R.string.login_username_placeholder)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(16.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = cs.primary,
                            unfocusedBorderColor = cs.outlineVariant,
                            focusedContainerColor = cs.surfaceContainerLowest,
                            unfocusedContainerColor = cs.surfaceContainerLowest,
                        ),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text, imeAction = ImeAction.Next),
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        text = stringResource(R.string.login_password),
                        style = MaterialTheme.typography.labelLarge,
                        color = cs.onSurface,
                    )
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = state.password,
                        onValueChange = viewModel::onPasswordChange,
                        placeholder = { Text(stringResource(R.string.login_password_placeholder)) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(16.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = cs.primary,
                            unfocusedBorderColor = cs.outlineVariant,
                            focusedContainerColor = cs.surfaceContainerLowest,
                            unfocusedContainerColor = cs.surfaceContainerLowest,
                        ),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                    )

                    if (state.error != null) {
                        Spacer(Modifier.height(16.dp))
                        Text(
                            text = state.error ?: "",
                            color = cs.error,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }

                    Spacer(Modifier.height(24.dp))
                    val canSubmit = !state.isLoading && state.username.isNotBlank() && state.password.isNotBlank()
                    val (submitInteraction, submitScale) = rememberPressScale(enabled = canSubmit)
                    Button(
                        onClick = viewModel::submit,
                        enabled = canSubmit,
                        interactionSource = submitInteraction,
                        modifier = Modifier.fillMaxWidth().height(48.dp).pressScaleEffect(submitScale),
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = cs.primary, contentColor = cs.onPrimary),
                    ) {
                        Text(
                            if (state.isLoading) stringResource(R.string.login_signing_in) else stringResource(R.string.login_action),
                            style = MaterialTheme.typography.labelLarge,
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    val (createInteraction, createScale) = rememberPressScale(enabled = canSubmit)
                    OutlinedButton(
                        onClick = viewModel::signup,
                        enabled = canSubmit,
                        interactionSource = createInteraction,
                        modifier = Modifier.fillMaxWidth().height(48.dp).pressScaleEffect(createScale),
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = cs.onSurface),
                    ) {
                        Text(stringResource(R.string.login_create_account), style = MaterialTheme.typography.labelLarge)
                    }
                }
            }

            Text(
                text = stringResource(R.string.login_footer),
                style = MaterialTheme.typography.labelSmall,
                color = cs.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                letterSpacing = 0.5.sp,
            )
        }
    }
}
