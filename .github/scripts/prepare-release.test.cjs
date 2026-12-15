const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { prepareRelease, releaseNotes } = require("./prepare-release.cjs");

const sha = "0123456789abcdef0123456789abcdef01234567";
const products = [["chat-widget", "w-v", "Chat-Widget"], ["chat-components", "c-v", "Chat-Components"]];
const workflow = readFileSync(path.join(__dirname, "../workflows/npm-release.yml"), "utf8").replace(/\r\n/g, "\n");
const prWorkflow = readFileSync(path.join(__dirname, "../workflows/release-package-pr.yml"), "utf8").replace(/\r\n/g, "\n");

function job(name) {
    const match = workflow.match(new RegExp(`^  ${name}:\\r?\\n([\\s\\S]*?)(?=^  [a-z-]+:|$(?![\\s\\S]))`, "m"));
    assert.ok(match, `Missing ${name} job`);
    return match[1];
}

for (const [product, prefix, heading] of products) {
    test(`${product}: main uses next and an ordered commit-specific prerelease`, () => {
        assert.deepEqual(prepareRelease(product, "2.0.1-beta.2", "refs/heads/main", sha, 123), {
            version: "2.0.1-main.123.g0123456", tag: "next", releaseTag: `${prefix}2.0.1-main.123.g0123456`
        });
        assert.throws(() => prepareRelease(product, "2.0.1", "refs/heads/main", "bad", 123));
        assert.throws(() => prepareRelease(product, "2.0.1", "refs/heads/main", sha, 0));
    });

    test(`${product}: only matching stable tags use latest`, () => {
        assert.equal(prepareRelease(product, "2.0.1", `refs/tags/${prefix}2.0.1`, sha, 1).tag, "latest");
        for (const [version, ref] of [
            ["2.0.1", `refs/tags/${prefix}2.0.2`],
            ["2.0.1-beta.1", `refs/tags/${prefix}2.0.1-beta.1`],
            ["2.0.1+build", `refs/tags/${prefix}2.0.1+build`],
            ["02.0.1", "refs/heads/main"],
            ["2.0.1\n", "refs/heads/main"],
            ["2.0.1", "refs/heads/feature/test"]
        ]) assert.throws(() => prepareRelease(product, version, ref, sha, 1), `${version} ${ref}`);
    });

    test(`${product}: notes are visible and scoped to the package and version`, () => {
        const changelog = `# ${heading}\n## [2.0.1] - 2026-12-09\n### Fixed\n- Fixed publishing.\n## [2.0.0]\n- Old note.\n# Other\n- Other note.\n`;
        assert.equal(releaseNotes(changelog, product, "2.0.1"), "### Fixed\n- Fixed publishing.\n");
        for (const body of [
            "", "<!-- hidden -->", "### Fixed", "- ** **", "<span></span>", "&nbsp;",
            "[]()", "[](https://example.test/a(b))", "[link]: https://example.test\n  \"Title\"",
            "Heading\n-------"
        ]) assert.throws(() => releaseNotes(`# ${heading}\n## [2.0.1]\n${body}\n# Other\n- Visible elsewhere.`, product, "2.0.1"), body);
        assert.throws(() => releaseNotes(`# Other\n## [2.0.1]\n- Other note.`, product, "2.0.1"));
        assert.throws(() => releaseNotes(`# ${heading}\n<!--\n## [2.0.1]\n-->\n- Hidden heading.`, product, "2.0.1"));
        assert.match(releaseNotes(`# ${heading}\n## [2.0.1]\n<!--\n## [hidden]\n-->\n- Real note.`, product, "2.0.1"), /Real note/);
    });

    test(`${product}: CLI emits metadata and rejects stable releases without notes`, () => {
        const dir = mkdtempSync(path.join(tmpdir(), "widget-release-"));
        try {
            mkdirSync(path.join(dir, product));
            writeFileSync(path.join(dir, product, "package.json"), JSON.stringify({ version: "2.0.1" }));
            writeFileSync(path.join(dir, ".nvmrc"), "22.23.2\n");
            execFileSync("git", ["init", "--quiet", dir]);
            execFileSync("git", ["-C", dir, "-c", "user.name=Release Test", "-c", "user.email=test@example.test",
                "commit", "--quiet", "--allow-empty", "-m", "test"]);
            const output = path.join(dir, "output");
            const env = { ...process.env, GITHUB_REF: "refs/heads/main", GITHUB_RUN_NUMBER: "123", GITHUB_OUTPUT: output };
            execFileSync(process.execPath, [path.join(__dirname, "prepare-release.cjs"), product], { cwd: dir, env });
            assert.match(readFileSync(output, "utf8"), /version=2\.0\.1-main\.123\.g[0-9a-f]{7}\ntag=next\nnode-version=22\.23\.2/);
            env.GITHUB_REF = "refs/pull/1/merge";
            execFileSync(process.execPath, [path.join(__dirname, "prepare-release.cjs"), product, "refs/heads/main"], { cwd: dir, env });
            env.GITHUB_REF = `refs/tags/${prefix}2.0.1`;
            writeFileSync(path.join(dir, "CHANGE_LOG.md"), `# ${heading}\n## [2.0.1]\n<!-- hidden -->`);
            assert.notEqual(spawnSync(process.execPath, [path.join(__dirname, "prepare-release.cjs"), product], { cwd: dir, env }).status, 0);
            writeFileSync(path.join(dir, "CHANGE_LOG.md"), `# ${heading}\n## [2.0.1]\n- Release note.\n`);
            execFileSync(process.execPath, [path.join(__dirname, "prepare-release.cjs"), product], { cwd: dir, env });
            assert.equal(readFileSync(path.join(dir, `${product}-release-notes.md`), "utf8"), "- Release note.\n");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test(`${product}: only the checkout-free publish job has OIDC permission`, () => {
        const build = job(`build-${product}`);
        const publish = job(`publish-${product}`);
        const release = job(`create-${product}-github-release`);
        assert.doesNotMatch(build, /id-token:|contents: write|npm@.*publish/);
        assert.match(build, /persist-credentials: false/);
        assert.match(build, /npx --yes npm@11\.12\.1 pack --ignore-scripts --json/);
        assert.match(build, /yarn install --ignore-scripts --frozen-lockfile/);
        assert.match(build, new RegExp(`node \\.github/scripts/prepare-release\\.cjs ${product}`));
        assert.match(build, /prepare-release\.test\.cjs/);
        assert.match(build, /path: release-assets\/\*/);
        assert.match(publish, /id-token: write/);
        assert.doesNotMatch(publish, /actions\/checkout|yarn |npm (?:install|ci|run)|node \.github/);
        assert.match(publish, /--ignore-scripts --provenance --tag "\$NPM_DIST_TAG"/);
        assert.match(publish, new RegExp(`needs: build-${product}`));
        assert.match(publish, new RegExp(`name: ${product}-npm-package`));
        assert.doesNotMatch(release, /actions\/checkout|run:/);
        assert.match(release, new RegExp(`release-assets/${product}-release-notes\\.md`));
        assert.doesNotMatch(release, /refs\/heads\/|prerelease:|generate_release_notes:/);
    });

    test(`${product}: only stable tags create a GitHub Release, so main never creates a ruleset-blocked tag`, () => {
        const prefix = product === "chat-widget" ? "w-v" : "c-v";
        const condition = job(`create-${product}-github-release`).match(/^ {4}if: (.+)$/m)[1];
        assert.equal(condition, `\${{ needs.publish-${product}.outputs.published == 'true' && startsWith(github.ref, 'refs/tags/${prefix}') }}`);
    });

    test(`${product}: packing retains the prepared version and does not run lifecycle scripts`, () => {
        const dir = mkdtempSync(path.join(tmpdir(), "widget-pack-"));
        try {
            const release = prepareRelease(product, "2.0.1", "refs/heads/main", sha, 123);
            writeFileSync(path.join(dir, "package.json"), JSON.stringify({
                name: `@microsoft/omnichannel-${product}`, version: release.version,
                files: ["lib"], scripts: { prepack: "node -e \"process.exit(42)\"", prepare: "node -e \"process.exit(42)\"" }
            }));
            for (const entry of ["lib/cjs/index.js", "lib/esm/index.js", "lib/types/index.d.ts"]) {
                mkdirSync(path.dirname(path.join(dir, entry)), { recursive: true });
                writeFileSync(path.join(dir, entry), "");
            }
            const packed = spawnSync("npx", ["--yes", "npm@11.12.1", "pack", "--ignore-scripts", "--json"], {
                cwd: dir, encoding: "utf8", shell: process.platform === "win32"
            });
            assert.equal(packed.status, 0, packed.stderr);
            const tarball = path.join(dir, JSON.parse(packed.stdout)[0].filename);
            const manifest = JSON.parse(execFileSync("tar", ["-xOzf", tarball, "package/package.json"], { encoding: "utf8" }));
            assert.equal(manifest.version, release.version);
            const contents = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" });
            for (const entry of ["lib/cjs/index.js", "lib/esm/index.js", "lib/types/index.d.ts"]) {
                assert.ok(contents.includes(`package/${entry}`));
            }
            const control = spawnSync("npx", ["--yes", "npm@11.12.1", "pack", "--json"], {
                cwd: dir, encoding: "utf8", shell: process.platform === "win32"
            });
            assert.notEqual(control.status, 0, "The negative control must execute the failing lifecycle script.");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test(`${product}: next guard skips stale heads and equal or newer runs`, () => {
        const publish = job(`publish-${product}`);
        const block = publish.match(/        run: \|\r?\n([\s\S]*?)(?=\r?\n      - name: Publish)/)[1]
            .replace(/^          /gm, "");
        assert.doesNotMatch(block, /\r/, "Linux Bash blocks must not contain carriage returns.");
        const dir = mkdtempSync(path.join(tmpdir(), "widget-next-"));
        try {
            for (const [head, next, expected] of [
                [sha, "", true], ["abcdef", "", false],
                [sha, "2.0.1-main.124.g0123456", false],
                [sha, "2.0.1-main.123.g0123456", false],
                [sha, "2.0.1-main.122.g0123456", true]
            ]) {
                const output = path.join(dir, "output");
                writeFileSync(output, "");
                const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c",
                    `gh() { printf '%s\\n' "$FAKE_HEAD"; }\nnpm() { printf '%s\\n' "$FAKE_NEXT"; }\n${block}`], {
                    encoding: "utf8", env: { ...process.env, FAKE_HEAD: head, FAKE_NEXT: next,
                        GITHUB_SHA: sha, GITHUB_RUN_NUMBER: "123", GITHUB_REPOSITORY: "microsoft/omnichannel-chat-widget",
                        PACKAGE_NAME: `@microsoft/omnichannel-${product}`, GITHUB_OUTPUT: output.replace(/\\/g, "/") }
                });
                assert.equal(result.status, 0, result.stderr);
                assert.equal(readFileSync(output, "utf8").trim(), `current=${expected}`);
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
}

test("hotfix scope remains widget-only and retains its package version", () => {
    assert.deepEqual(prepareRelease("chat-widget", "2.0.1-hotfix.1", "refs/heads/hotfix/repair", sha, 1), {
        version: "2.0.1-hotfix.1", tag: "hotfix", releaseTag: "w-v2.0.1-hotfix.1"
    });
    assert.throws(() => prepareRelease("chat-components", "1.2.0", "refs/heads/hotfix/repair", sha, 1));
    assert.throws(() => prepareRelease("unknown", "1.2.0", "refs/heads/main", sha, 1));
});

test("PR checks build and pack both prerelease packages without publish permissions", () => {
    assert.match(prWorkflow, /package: \[chat-widget, chat-components\]/);
    assert.match(prWorkflow, /'\.github\/scripts\/\*\*'/);
    assert.match(prWorkflow, /persist-credentials: false/);
    assert.match(prWorkflow, /prepare-release\.test\.cjs/);
    assert.match(prWorkflow, /prepare-release\.cjs \$\{\{ matrix.package \}\} refs\/heads\/main/);
    assert.match(prWorkflow, /yarn install --ignore-scripts/);
    assert.match(prWorkflow, /run: yarn build/);
    assert.match(prWorkflow, /npx --yes npm@11\.12\.1 pack --ignore-scripts --json/);
    assert.doesNotMatch(prWorkflow, /id-token:|contents: write|npm@.*publish/);
    for (const prefix of ["w-v", "c-v"]) assert.ok(workflow.includes(`'!${prefix}*-*'`));
});

test("Linux PR checkout retains the CRLF format required by package lint", () => {
    const config = prWorkflow.match(/run: (git config --global core\.autocrlf true)/);
    assert.ok(config, "Configure CRLF before checkout, as in the npm release builds.");
    assert.ok(config.index < prWorkflow.indexOf("uses: actions/checkout"));
    const dir = mkdtempSync(path.join(tmpdir(), "widget-crlf-"));
    try {
        execFileSync("git", ["init", "--quiet", dir]);
        execFileSync("git", ["-C", dir, "config", "core.autocrlf", "false"]);
        writeFileSync(path.join(dir, "source.ts"), "export const value = 1;\n");
        execFileSync("git", ["-C", dir, "add", "source.ts"]);
        execFileSync("git", ["-C", dir, "-c", "user.name=Release Test", "-c", "user.email=test@example.test",
            "commit", "--quiet", "-m", "fixture"]);
        // Use local config to avoid changing the developer's global git configuration.
        execFileSync("git", ["-C", dir, ...config[1].split(" ").slice(1).filter(arg => arg !== "--global")]);
        rmSync(path.join(dir, "source.ts"));
        execFileSync("git", ["-C", dir, "restore", "--worktree", "source.ts"]);
        assert.equal(readFileSync(path.join(dir, "source.ts"), "utf8"), "export const value = 1;\r\n");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("CRLF workflows still run both extracted stale-main guards", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "widget-crlf-guard-"));
    try {
        const scripts = path.join(dir, ".github", "scripts");
        const workflows = path.join(dir, ".github", "workflows");
        mkdirSync(scripts, { recursive: true });
        mkdirSync(workflows, { recursive: true });
        for (const name of ["prepare-release.cjs", "prepare-release.test.cjs"]) {
            writeFileSync(path.join(scripts, name), readFileSync(path.join(__dirname, name)));
        }
        writeFileSync(path.join(workflows, "npm-release.yml"), workflow.replace(/\r?\n/g, "\r\n"));
        writeFileSync(path.join(workflows, "release-package-pr.yml"), prWorkflow.replace(/\r?\n/g, "\r\n"));
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=next guard",
            path.join(scripts, "prepare-release.test.cjs")], { encoding: "utf8", timeout: 30000, env });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /# pass 2/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
