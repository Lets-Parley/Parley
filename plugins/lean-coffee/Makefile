GUEST_SRC := ../../sdk/plugin-sdk/src/host.js .build/manifest.js domain/meeting.js adapters/storage.js guest.js

.PHONY: test clean-ui
test: bundle
	node --test --test-concurrency=1 --test-timeout=15000 test/*.test.mjs test/domain/*.test.mjs

.build/manifest.js: manifest.json
	mkdir -p .build
	{ printf 'var MANIFEST = '; cat manifest.json; printf ';\n'; } > $@

ui.js: build-ui.mjs domain/meeting.js $(wildcard ui/* fonts/*) ../../web/src/tabletop.css
	node build-ui.mjs

bundle: ui.js slots.json

clean: clean-ui
clean-ui:
	rm -f ui.js

include ../../sdk/plugin-sdk/extism.mk
