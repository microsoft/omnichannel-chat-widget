const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");

const packages = {
    "chat-widget": { prefix: "w-v", heading: "Chat-Widget" },
    "chat-components": { prefix: "c-v", heading: "Chat-Components" }
};
const numeric = "(?:0|[1-9][0-9]*)";
const identifier = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
const semver = new RegExp(`^${numeric}\\.${numeric}\\.${numeric}(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

function prepareRelease(packageName, version, ref, sha, runNumber) {
    const product = packages[packageName];
    if (!Object.hasOwn(packages, packageName)) {
        throw new Error("A supported package is required.");
    }
    if (typeof version !== "string" || version.trim() !== version || !semver.test(version)) {
        throw new Error("package.json must contain a valid semantic version.");
    }
    const isMain = ref === "refs/heads/main";
    const isHotfix = packageName === "chat-widget" && typeof ref === "string" && ref.startsWith("refs/heads/hotfix/");
    const isStable = ref === `refs/tags/${product.prefix}${version}` && !/[+-]/.test(version);
    if (!isMain && !isHotfix && !isStable) {
        throw new Error(`Unsupported release ref or mismatched stable tag: ${ref}`);
    }
    if (isMain) {
        if (!/^[0-9a-f]{7,40}$/.test(sha) || !/^[1-9][0-9]*$/.test(String(runNumber))) {
            throw new Error("A Git commit and workflow run number are required for a main prerelease.");
        }
        version = `${version.split(/[+-]/)[0]}-main.${runNumber}.g${sha.slice(0, 7)}`;
    }
    return { version, tag: isMain ? "next" : isHotfix ? "hotfix" : "latest", releaseTag: `${product.prefix}${version}` };
}

function releaseNotes(changelog, packageName, version) {
    if (!Object.hasOwn(packages, packageName)) {
        throw new Error("A supported package is required.");
    }
    const lines = changelog.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/);
    let inProduct = false;
    let capture = false;
    const notes = [];
    for (const line of lines) {
        if (/^# /.test(line)) {
            if (inProduct) break;
            inProduct = line.trim() === `# ${packages[packageName].heading}`;
        } else if (inProduct && /^## \[/.test(line)) {
            if (capture) break;
            capture = line === `## [${version}]` || line.startsWith(`## [${version}] - `);
        } else if (capture) {
            notes.push(line);
        }
    }
    const visible = notes.join("\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&[#0-9A-Za-z]+;/g, "")
        .replace(/^ {0,3}\[[^\n]*\]:[^\n]*(?:\n[ \t]+["'(][^\n]*)?/gm, "")
        .replace(/^[^\n]+\n {0,3}(?:=+|-+)[ \t]*$/gm, "")
        .replace(/^ {0,3}#+(?:[ \t]+|$).*$/gm, "")
        .replace(/!?\[\]\((?:[^()]|\([^()]*\))*\)/g, "");
    if (!capture || !/[A-Za-z0-9]/.test(visible)) {
        throw new Error(`No visible release notes exist for ${packageName} ${version}.`);
    }
    return notes.join("\n").trim() + "\n";
}

if (require.main === module) {
    const packageName = process.argv[2];
    if (!Object.hasOwn(packages, packageName)) {
        throw new Error("Usage: node .github/scripts/prepare-release.cjs <chat-widget|chat-components>");
    }
    const pkg = JSON.parse(readFileSync(`${packageName}/package.json`, "utf8"));
    const nodeVersion = readFileSync(".nvmrc", "utf8").trim();
    if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(nodeVersion)) {
        throw new Error(".nvmrc must contain an exact Node.js version.");
    }
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const release = prepareRelease(packageName, pkg.version, process.argv[3] || process.env.GITHUB_REF, sha, process.env.GITHUB_RUN_NUMBER);
    if (release.tag === "latest") {
        writeFileSync(`${packageName}-release-notes.md`,
            releaseNotes(readFileSync("CHANGE_LOG.md", "utf8"), packageName, release.version));
    }
    appendFileSync(process.env.GITHUB_OUTPUT,
        `version=${release.version}\ntag=${release.tag}\nnode-version=${nodeVersion}\nrelease-tag=${release.releaseTag}\n`);
}

module.exports = { prepareRelease, releaseNotes };
