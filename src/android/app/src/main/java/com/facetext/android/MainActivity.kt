package com.facetext.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel
import com.facetext.android.data.api.ApiClient
import com.facetext.android.data.api.MediaClient
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.thread.ThreadThemeStore
import com.facetext.android.data.ws.WsClient
import com.facetext.android.ui.inbox.InboxScreen
import com.facetext.android.ui.inbox.InboxViewModel
import com.facetext.android.ui.login.LoginScreen
import com.facetext.android.ui.login.LoginViewModel
import com.facetext.android.ui.settings.SettingsScreen
import com.facetext.android.ui.theme.FaceTextTheme
import com.facetext.android.ui.theme.ThemeMode

class MainActivity : ComponentActivity() {
    private lateinit var tokenStore: TokenStore
    private lateinit var wsClient: WsClient

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        tokenStore = TokenStore(this)
        val api = ApiClient.api(tokenStore)
        val mediaClient = MediaClient(this, tokenStore)
        val threadThemeStore = ThreadThemeStore(this)
        wsClient = WsClient(tokenStore)

        setContent {
            var themeMode by rememberSaveable { mutableStateOf(ThemeMode.System) }
            var showSettings by rememberSaveable { mutableStateOf(false) }
            FaceTextTheme(themeMode = themeMode) {
                val loginVm: LoginViewModel = viewModel(factory = LoginViewModel.factory(api, tokenStore))
                val state by loginVm.state.collectAsState()
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surfaceContainerLowest) {
                    val user = state.user
                    if (user == null) {
                        showSettings = false
                        LoginScreen(loginVm)
                    } else if (showSettings) {
                        SettingsScreen(
                            username = user.username,
                            serverLabel = "self-hosted",
                            themeMode = themeMode,
                            onThemeModeChange = { themeMode = it },
                            onBack = { showSettings = false },
                            onLogout = {
                                showSettings = false
                                wsClient.close()
                                tokenStore.clear()
                                viewModelStore.clear() // closes keyed ThreadViewModels/WS clients
                            },
                        )
                    } else {
                        val inboxVm: InboxViewModel = viewModel(
                            key = "inbox-${user.id}",
                            factory = InboxViewModel.factory(api, tokenStore, user.id),
                        )
                        InboxScreen(
                            viewModel = inboxVm,
                            api = api,
                            mediaClient = mediaClient,
                            themeStore = threadThemeStore,
                            tokenStore = tokenStore,
                            myUserId = user.id,
                            onLogout = {
                                wsClient.close()
                                tokenStore.clear()
                                viewModelStore.clear() // closes keyed ThreadViewModels/WS clients
                            },
                            onOpenSettings = { showSettings = true },
                        )
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        if (isFinishing) wsClient.close()
        super.onDestroy()
    }
}
