build:
    npm run build

test:
    npm test

typecheck:
    npm run typecheck

lint:
    npm run lint

format-check:
    npm run format:check

ci:
    npm run lint
    npm run format:check
    npm run typecheck
    npm run build
    npm test

publish-dry:
    npm pack --dry-run

publish:
    npm publish --access public

# Pack the old package name, which only re-exports this one
legacy-pack:
    cd legacy-package && npm pack --dry-run

# Publish the forwarding release of the old name, then deprecate it (needs npm login)
legacy-publish:
    cd legacy-package && npm publish --access public
    npm deprecate "asd-ttyd-client" "Moved to @viaalink/ttyd-client (same exexViaTTYD call). This name gets no new releases."
