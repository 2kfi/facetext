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
import com.facetext.android.ui.theme.FaceTextTheme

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
            FaceTextTheme {
                val loginVm: LoginViewModel = viewModel(factory = LoginViewModel.factory(api, tokenStore))
                val state by loginVm.state.collectAsState()
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                    val user = state.user
                    if (user == null) {
                        LoginScreen(loginVm)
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
                                inboxVm.logout()
                                loginVm.logout()
                            },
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
