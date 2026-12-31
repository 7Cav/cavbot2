#!/usr/bin/env bash
# .github/scripts/gate.sh
#
# The CI gate. CI's Gate job runs this script, so a pass here is a pass in
# CI. Run it from anywhere in the repo before you push.

set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
scripts=.github/scripts

step() { printf '\n==> %s\n' "$*"; }

# What this run tests, read before any step so a commit made mid-run cannot
# change the summary.
commit=$(git rev-parse --short HEAD)
if [[ -z "$(git status --porcelain)" ]]; then
    tree="working tree clean"
else
    tree="working tree has uncommitted changes"
fi

step "glossary entry format"
# Each GLOSSARY.md entry is a bare `**Term**:` line with its definition below.
# Bulleted entries are the retired style.
bad=$(grep -nHE '^[[:space:]]*- |^\*\*' GLOSSARY.md | grep -vE '^GLOSSARY\.md:[0-9]+:\*\*[^*]+\*\*:$' || true)
if [[ -n "$bad" ]]; then
    printf '%s\n' "$bad"
    cat <<'MSG'
Write each entry as a term line, its definition, then the words to avoid,
with a blank line between entries:

**Term**:
One or two sentences on what the term is.
_Avoid_: synonym, other synonym
MSG
    exit 1
fi

step "dependencies"
pnpm install --frozen-lockfile

step "typecheck and lint"
pnpm check

step "panel client build"
pnpm build

step "script tests"
for t in "$scripts"/*_test.sh; do
    "$t"
done

step "tests"
pnpm test

# A summary to paste into a reviewer's prompt, so they can tell which tree
# passed without running the suite again.
step "gate passed"
echo "commit $commit, $tree, node $(node --version)"
