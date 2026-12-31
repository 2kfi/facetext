.PHONY: check smoke dev dev-server dev-web dev-android dev-infra

REQUIRED_DIRS := src/shared src/server src/web src/android infra
REQUIRED_TOOLS := git node npm

check:
	@ok=1; \
	for tool in $(REQUIRED_TOOLS); do \
		if command -v $$tool >/dev/null 2>&1; then \
			echo "OK   tool: $$tool ($$(command -v $$tool))"; \
		else \
			echo "FAIL tool: $$tool (not found in PATH)"; \
			ok=0; \
		fi; \
	done; \
	for dir in $(REQUIRED_DIRS); do \
		if [ -d "$$dir" ]; then \
			echo "OK   dir:  $$dir"; \
		else \
			echo "FAIL dir:  $$dir (missing)"; \
			ok=0; \
		fi; \
	done; \
	if [ "$$ok" -ne 1 ]; then \
		echo "FAIL smoke check: missing required toolchain or directory."; \
		exit 1; \
	fi; \
	echo "OK   smoke check passed."

smoke: check

dev:
	@echo "FAIL dev: no runnable app yet. Use a component target (see README)." && exit 1

dev-server:
	@echo "FAIL dev-server: not implemented yet (Ticket 5)." && exit 1

dev-web:
	@echo "FAIL dev-web: not implemented yet (Ticket 11)." && exit 1

dev-android:
	@echo "FAIL dev-android: not implemented yet (Ticket 16)." && exit 1

dev-infra:
	@echo "FAIL dev-infra: not implemented yet (Ticket 9)." && exit 1
