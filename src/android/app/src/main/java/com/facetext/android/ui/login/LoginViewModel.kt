package com.facetext.android.ui.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.facetext.android.data.api.FaceTextApi
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.model.LoginRequest
import com.facetext.android.data.model.SignupRequest
import com.facetext.android.data.model.UserDTO
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import retrofit2.HttpException
import java.io.IOException

data class LoginUiState(
    val username: String = "",
    val password: String = "",
    val isLoading: Boolean = false,
    val restoringSession: Boolean = false,
    val user: UserDTO? = null,
    val error: String? = null,
)

class LoginViewModel(
    private val api: FaceTextApi,
    private val tokenStore: TokenStore,
) : ViewModel() {
    private val _state = MutableStateFlow(LoginUiState())
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    init {
        observeAuthToken()
        restoreSessionIfPossible()
    }

    fun onUsernameChange(value: String) = _state.update { it.copy(username = value, error = null) }
    fun onPasswordChange(value: String) = _state.update { it.copy(password = value, error = null) }

    fun submit() {
        val s = _state.value
        if (s.isLoading || s.username.isBlank() || s.password.isBlank()) return
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            try {
                val res = api.login(LoginRequest(username = s.username.trim(), password = s.password))
                tokenStore.setToken(res.token)
                _state.update { it.copy(isLoading = false, user = res.user, password = "") }
            } catch (e: HttpException) {
                val msg = if (e.code() == 401 || e.code() == 400) {
                    "Invalid username or password."
                } else {
                    "Login failed (${e.code()})."
                }
                _state.update { it.copy(isLoading = false, error = msg) }
            } catch (_: IOException) {
                _state.update { it.copy(isLoading = false, error = "Network error. Check server URL and connection.") }
            } catch (_: Exception) {
                _state.update { it.copy(isLoading = false, error = "Could not log in. Try again.") }
            }
        }
    }

    fun signup() {
        val s = _state.value
        if (s.isLoading || s.username.isBlank() || s.password.isBlank()) return
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            try {
                val res = api.signup(SignupRequest(username = s.username.trim(), password = s.password))
                tokenStore.setToken(res.token)
                _state.update { it.copy(isLoading = false, user = res.user, password = "") }
            } catch (e: HttpException) {
                val msg = when (e.code()) {
                    409 -> "Username already taken."
                    400 -> "Invalid username or password."
                    else -> "Signup failed (${e.code()})."
                }
                _state.update { it.copy(isLoading = false, error = msg) }
            } catch (_: IOException) {
                _state.update { it.copy(isLoading = false, error = "Network error. Check server URL and connection.") }
            } catch (_: Exception) {
                _state.update { it.copy(isLoading = false, error = "Could not create account. Try again.") }
            }
        }
    }

    fun logout() {
        tokenStore.clear()
        _state.update { LoginUiState() }
    }

    private fun observeAuthToken() {
        viewModelScope.launch {
            tokenStore.tokenFlow.collect { token ->
                if (token == null && _state.value.user != null) {
                    // 401 recovery or explicit clear: return to login.
                    _state.update { LoginUiState() }
                }
            }
        }
    }

    private fun restoreSessionIfPossible() {
        val token = tokenStore.getToken() ?: return
        if (_state.value.user != null || _state.value.restoringSession) return
        _state.update { it.copy(restoringSession = true, error = null) }
        viewModelScope.launch {
            try {
                val me = api.me().user
                // Token may have been cleared while request was in flight.
                if (tokenStore.getToken() == null) {
                    _state.update { it.copy(restoringSession = false) }
                    return@launch
                }
                _state.update { it.copy(restoringSession = false, user = me) }
            } catch (e: HttpException) {
                if (e.code() == 401) {
                    tokenStore.clear()
                    _state.update { LoginUiState() }
                } else {
                    _state.update { it.copy(restoringSession = false, error = "Could not restore session.") }
                }
            } catch (_: IOException) {
                _state.update { it.copy(restoringSession = false, error = "Network error. Check server URL and connection.") }
            } catch (_: Exception) {
                _state.update { it.copy(restoringSession = false, error = "Could not restore session.") }
            }
        }
    }

    companion object {
        fun factory(api: FaceTextApi, tokenStore: TokenStore): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    LoginViewModel(api, tokenStore) as T
            }
    }
}
