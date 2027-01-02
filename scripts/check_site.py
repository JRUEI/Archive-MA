#!/usr/bin/env python3
"""Pre-deployment site integrity checker for My_Archive (JRUEI/Archive-MA).

Pure Python 3 standard library. Shared by local runs and GitHub Actions CI.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.parse

REPO_ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_DIR_NAMES = {
    "scripts",
    "tools",
    ".github",
    ".git",
    "docs",
    "content",
    "src",
    "node_modules",
    ".claude",
    "exports",
    ".next",
}

FORBIDDEN_FILE_NAMES = {
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "next.config.ts",
    "next.config.mjs",
    "next.config.js",
    "eslint.config.mjs",
    "postcss.config.mjs",
    "AGENTS.md",
    "CLAUDE.md",
    "README.md",
    ".gitignore",
}

FORBIDDEN_EXTENSIONS = {
    ".py",
    ".bat",
    ".ps1",
    ".ts",
    ".tsx",
    ".json3",
}

TEXT_SCAN_EXTENSIONS = {".html", ".js", ".css", ".json", ".txt"}

SENSITIVE_PATH_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Windows local path (E:\\Documents\\AI_Project)", re.compile(r"E:(?:\\{1,2}|/)Documents(?:\\{1,2}|/)AI_Project", re.IGNORECASE)),
    ("macOS local path (/Users/jonathan_mac_mini/)", re.compile(r"/Users/jonathan_mac_mini/", re.IGNORECASE)),
    ("file:/// URI", re.compile(r"file:///", re.IGNORECASE)),
]

SKIP_LINK_PREFIXES = (
    "http://",
    "https://",
    "//",
    "mailto:",
    "tel:",
    "data:",
    "blob:",
    "javascript:",
    "#",
)

DYNAMIC_TEMPLATE_TOKENS = ("${", "{{", "}}", "<%", "%>")

REQUIRED_VIDEO_FIELDS = ("title", "channel", "folder", "date", "youtube")
YOUTUBE_ID_RE = re.compile(r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:.*&)?v=|(?:embed|v)/))([a-zA-Z0-9_-]{11})")
TRANSCRIPT_LINE_RE = re.compile(
    r"^\[(\d{2}:\d{2}(?::\d{2})?)(?:\.(\d))?(?:-(\d{2}:\d{2}(?::\d{2})?)(?:\.(\d))?)?\]\s*(.+)$"
)
FRONTMATTER_RE = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n(.*)$", re.DOTALL)
FIELD_LINE_RE = re.compile(r"^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$")
NOINDEX_RE = re.compile(r"\bnoindex\b", re.IGNORECASE)
CLAUDE_COAUTHOR_RE = re.compile(r"Co-Authored-By:.*(?:claude|anthropic)", re.IGNORECASE)


class PageHTMLInspector(HTMLParser):
    """Collect title, robots meta tags, and local href/src references from HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.in_title = False
        self.has_title_tag = False
        self.title_chunks: list[str] = []
        self.robots_contents: list[str] = []
        self.refs: list[tuple[str, str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_lower = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}

        if tag_lower == "title":
            self.has_title_tag = True
            self.in_title = True

        if tag_lower == "meta":
            if attr_map.get("name", "").strip().lower() == "robots":
                self.robots_contents.append(attr_map.get("content", ""))

        for attr_name in ("href", "src"):
            if attr_name in attr_map:
                self.refs.append((tag_lower, attr_name, attr_map[attr_name]))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag.lower() == "title":
            self.in_title = False

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self.in_title = False

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title_chunks.append(data)

    @property
    def title_text(self) -> str:
        return "".join(self.title_chunks).strip()


def to_seconds(hms: str, dec: str | None) -> float:
    parts = [int(p) for p in hms.split(":")]
    total = 0
    for part in parts:
        total = total * 60 + part
    return total + (int(dec) / 10.0 if dec is not None else 0.0)


def parse_frontmatter_scalars(frontmatter: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    for raw_line in frontmatter.splitlines():
        if not raw_line or raw_line[0].isspace() or raw_line.lstrip().startswith("#"):
            continue
        match = FIELD_LINE_RE.match(raw_line)
        if not match:
            continue
        key, value = match.group(1), match.group(2).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1].strip()
        fields[key] = value
    return fields


def check_publish_cleanliness(out_dir: Path) -> list[str]:
    errors: list[str] = []
    if not out_dir.exists() or not out_dir.is_dir():
        return [f"Publish directory does not exist: {out_dir} (run: GITHUB_ACTIONS=true npm run build)"]

    entries = list(out_dir.rglob("*"))
    if not entries:
        return [f"Publish directory is empty: {out_dir}"]

    if not (out_dir / "index.html").is_file():
        errors.append(f"Missing homepage: {out_dir / 'index.html'}")

    for path in sorted(entries):
        rel = path.relative_to(out_dir)
        parts = rel.parts
        for part in parts[:-1]:
            if part in FORBIDDEN_DIR_NAMES:
                errors.append(f"Forbidden internal directory in publish output: {rel}")
                break
        if path.is_dir() and path.name in FORBIDDEN_DIR_NAMES:
            errors.append(f"Forbidden internal directory in publish output: {rel}")
        elif path.is_file():
            if path.name in FORBIDDEN_FILE_NAMES or path.name.startswith(".env"):
                errors.append(f"Forbidden internal file in publish output: {rel}")
            elif path.suffix.lower() in FORBIDDEN_EXTENSIONS:
                errors.append(f"Forbidden file extension ({path.suffix}) in publish output: {rel}")

    return errors


def inspect_html_files(out_dir: Path) -> tuple[dict[Path, PageHTMLInspector], list[str]]:
    errors: list[str] = []
    inspectors: dict[Path, PageHTMLInspector] = {}
    html_files = sorted(out_dir.rglob("*.html"))

    if not html_files:
        return inspectors, [f"No HTML files found in {out_dir}"]

    for html_file in html_files:
        rel = html_file.relative_to(out_dir)
        try:
            content = html_file.read_text(encoding="utf-8")
        except Exception as exc:
            errors.append(f"{rel}: failed to read UTF-8 HTML ({exc})")
            continue

        if not content.strip():
            errors.append(f"{rel}: HTML file is empty")
            continue

        if not re.search(r"<!DOCTYPE\s+html\b[^>]*>", content, re.IGNORECASE):
            errors.append(f"{rel}: missing <!DOCTYPE html>")

        if not re.search(r"</html\s*>", content, re.IGNORECASE):
            errors.append(f"{rel}: missing closing </html>")

        inspector = PageHTMLInspector()
        try:
            inspector.feed(content)
            inspector.close()
        except Exception as exc:
            errors.append(f"{rel}: HTML parse error ({exc})")
            continue

        if not inspector.has_title_tag or not inspector.title_text:
            errors.append(f"{rel}: missing or empty <title>")

        inspectors[html_file] = inspector

    return inspectors, errors


def check_json_files(out_dir: Path) -> list[str]:
    errors: list[str] = []
    for json_file in sorted(out_dir.rglob("*.json")):
        rel = json_file.relative_to(out_dir)
        try:
            raw = json_file.read_text(encoding="utf-8")
        except Exception as exc:
            errors.append(f"{rel}: failed to read JSON ({exc})")
            continue
        if not raw.strip():
            errors.append(f"{rel}: JSON file is empty")
            continue
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            errors.append(f"{rel}: invalid JSON ({exc})")
            continue
        if parsed in ({}, [], "", None):
            errors.append(f"{rel}: JSON root value is empty")
    return errors


def check_js_files(out_dir: Path) -> tuple[list[str], str | None]:
    errors: list[str] = []
    js_files = sorted(out_dir.rglob("*.js"))

    for js_file in js_files:
        rel = js_file.relative_to(out_dir)
        try:
            if js_file.stat().st_size == 0 or not js_file.read_text(encoding="utf-8").strip():
                errors.append(f"{rel}: JS file is empty")
        except Exception as exc:
            errors.append(f"{rel}: failed to read JS ({exc})")

    node_bin = shutil.which("node")
    if not node_bin:
        return errors, "node not found; skipped `node --check` on JS files"

    def run_node_check(js_path: Path) -> str | None:
        proc = subprocess.run(
            [node_bin, "--check", str(js_path)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            rel = js_path.relative_to(out_dir)
            detail = (proc.stderr or proc.stdout).strip().splitlines()[:3]
            return f"{rel}: node --check failed: {' | '.join(detail)}"
        return None

    with ThreadPoolExecutor(max_workers=min(8, max(1, len(js_files)))) as pool:
        for result in pool.map(run_node_check, js_files):
            if result:
                errors.append(result)

    return errors, None


def check_video_data(content_dir: Path, out_dir: Path) -> tuple[int, list[str]]:
    errors: list[str] = []
    if not content_dir.exists() or not content_dir.is_dir():
        return 0, [f"Video content directory not found: {content_dir}"]

    md_files = sorted(content_dir.glob("*.md"))
    if not md_files:
        return 0, [f"No video markdown files found in {content_dir} (video list must be non-empty)"]

    homepage_path = out_dir / "index.html"
    homepage_html = homepage_path.read_text(encoding="utf-8") if homepage_path.is_file() else ""

    for md_file in md_files:
        video_id = md_file.stem
        rel = md_file.name
        try:
            raw = md_file.read_text(encoding="utf-8")
        except Exception as exc:
            errors.append(f"{rel}: failed to read video file ({exc})")
            continue

        fm_match = FRONTMATTER_RE.match(raw)
        if not fm_match:
            errors.append(f"{rel}: missing valid YAML frontmatter block")
            continue

        fields = parse_frontmatter_scalars(fm_match.group(1))
        for req in REQUIRED_VIDEO_FIELDS:
            if not fields.get(req):
                errors.append(f"{rel}: missing or empty frontmatter field '{req}'")

        yt_url = fields.get("youtube", "")
        if yt_url:
            id_match = YOUTUBE_ID_RE.search(yt_url)
            parsed_id = id_match.group(1) if id_match else None
            if parsed_id != video_id:
                errors.append(
                    f"{rel}: youtube URL ID ({parsed_id or 'unparseable'}) does not match filename '{video_id}'"
                )

        prev_start = -1.0
        prev_end: float | None = None
        transcript_count = 0
        for line_no, raw_line in enumerate(fm_match.group(2).splitlines(), start=1):
            stripped = raw_line.strip()
            if not stripped.startswith("["):
                continue
            m = TRANSCRIPT_LINE_RE.match(stripped)
            if not m:
                errors.append(f"{rel}: body line {line_no} invalid transcript timestamp format")
                continue
            start_s = to_seconds(m.group(1), m.group(2))
            if start_s < prev_start:
                errors.append(f"{rel}: body line {line_no} timestamp moves backwards")
            if prev_end is not None and prev_end > start_s:
                errors.append(f"{rel}: body line {line_no} starts before previous line end")
            end_s = to_seconds(m.group(3), m.group(4)) if m.group(3) else None
            if end_s is not None and end_s <= start_s:
                errors.append(f"{rel}: body line {line_no} end timestamp must be after start")
            prev_start = start_s
            prev_end = end_s
            transcript_count += 1

        if transcript_count == 0:
            errors.append(f"{rel}: contains 0 transcript lines")

        built_page = out_dir / "videos" / video_id / "index.html"
        if not built_page.is_file() or built_page.stat().st_size == 0:
            errors.append(f"{rel}: built video page missing or empty ({built_page.relative_to(out_dir)})")

        if homepage_html and video_id not in homepage_html:
            errors.append(f"{rel}: video ID '{video_id}' not found in built homepage index.html")

    return len(md_files), errors


def check_relative_links(
    out_dir: Path,
    inspectors: dict[Path, PageHTMLInspector],
    base_path: str,
) -> tuple[int, list[str]]:
    errors: list[str] = []
    out_root = out_dir.resolve()
    normalized_base = base_path.strip()
    if normalized_base == "/":
        normalized_base = ""
    elif normalized_base:
        if not normalized_base.startswith("/"):
            normalized_base = "/" + normalized_base
        normalized_base = normalized_base.rstrip("/")

    checked_count = 0
    for html_file, inspector in sorted(inspectors.items()):
        rel_html = html_file.relative_to(out_dir)
        for tag, attr_name, raw_val in inspector.refs:
            val = raw_val.strip()
            if not val:
                continue
            val_lower = val.lower()
            if any(val_lower.startswith(prefix) for prefix in SKIP_LINK_PREFIXES):
                continue
            if any(token in val for token in DYNAMIC_TEMPLATE_TOKENS):
                continue

            # Strip fragment and query string
            clean_path = val.split("#", 1)[0].split("?", 1)[0]
            if not clean_path:
                continue
            decoded_path = urllib.parse.unquote(clean_path)
            checked_count += 1

            if decoded_path.startswith("/"):
                if normalized_base:
                    if decoded_path == normalized_base or decoded_path.startswith(normalized_base + "/"):
                        rel_target = decoded_path[len(normalized_base):].lstrip("/")
                    else:
                        errors.append(
                            f"{rel_html}: <{tag} {attr_name}=\"{raw_val}\"> missing expected basePath '{normalized_base}'"
                        )
                        continue
                else:
                    rel_target = decoded_path.lstrip("/")
                target = (out_root / rel_target).resolve()
                is_dir_ref = rel_target == "" or decoded_path.endswith("/")
            else:
                target = (html_file.parent / decoded_path).resolve()
                is_dir_ref = decoded_path.endswith("/")

            if target != out_root and out_root not in target.parents:
                errors.append(f"{rel_html}: <{tag} {attr_name}=\"{raw_val}\"> escapes publish root")
                continue

            if is_dir_ref:
                exists = (target / "index.html").is_file()
            else:
                exists = (
                    target.is_file()
                    or (target / "index.html").is_file()
                    or Path(f"{target}.html").is_file()
                )

            if not exists:
                errors.append(f"{rel_html}: broken local {attr_name}=\"{raw_val}\" (target not found in {out_dir.name}/)")

    return checked_count, errors


def check_noindex(out_dir: Path, inspectors: dict[Path, PageHTMLInspector]) -> list[str]:
    errors: list[str] = []
    for html_file, inspector in sorted(inspectors.items()):
        rel = html_file.relative_to(out_dir)
        has_noindex = any(NOINDEX_RE.search(content) for content in inspector.robots_contents)
        if not has_noindex:
            errors.append(f"{rel}: missing <meta name=\"robots\" content=\"noindex...\">")
    return errors


def check_sensitive_paths(out_dir: Path) -> tuple[int, list[str]]:
    errors: list[str] = []
    scanned = 0
    for path in sorted(out_dir.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in TEXT_SCAN_EXTENSIONS:
            continue
        scanned += 1
        rel = path.relative_to(out_dir)
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except Exception as exc:
            errors.append(f"{rel}: failed to scan text file ({exc})")
            continue

        for label, pattern in SENSITIVE_PATH_PATTERNS:
            match = pattern.search(text)
            if match:
                line_no = text.count("\n", 0, match.start()) + 1
                errors.append(f"{rel}:{line_no}: leaked {label} -> '{match.group(0)}'")
    return scanned, errors


def check_git_history(repo_root: Path, commit_count: int) -> list[str]:
    proc = subprocess.run(
        ["git", "-C", str(repo_root), "log", "-n", str(commit_count), "--format=%H%x1f%B%x1e"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return [f"git log failed: {(proc.stderr or proc.stdout).strip()}"]

    errors: list[str] = []
    records = [rec for rec in proc.stdout.split("\x1e") if rec.strip()]
    if not records:
        return ["git log returned no commits"]

    for rec in records:
        if "\x1f" not in rec:
            continue
        sha, body = rec.split("\x1f", 1)
        sha = sha.strip()
        for line in body.splitlines():
            if CLAUDE_COAUTHOR_RE.search(line):
                errors.append(f"commit {sha[:10]}: forbidden trailer -> {line.strip()}")
    return errors


def report_section(title: str, errors: list[str], detail: str = "") -> bool:
    if errors:
        print(f"[FAIL] {title} ({len(errors)} error{'s' if len(errors) != 1 else ''})")
        for err in errors:
            print(f"  - {err}")
        return False
    suffix = f" ({detail})" if detail else ""
    print(f"[PASS] {title}{suffix}")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Pre-deploy checks for My_Archive static site.")
    parser.add_argument(
        "--out-dir",
        default="out",
        help="Static export directory to validate (default: out, relative to repo root).",
    )
    parser.add_argument(
        "--content-dir",
        default="content/videos",
        help="Video markdown content directory (default: content/videos, relative to repo root).",
    )
    parser.add_argument(
        "--base-path",
        default="/Archive-MA",
        help="Expected GitHub Pages basePath prefix for root-relative URLs (default: /Archive-MA).",
    )
    parser.add_argument(
        "--check-git",
        action="store_true",
        help="Also verify recent git commits do not contain Claude/Anthropic Co-Authored-By trailers.",
    )
    parser.add_argument(
        "--git-commits",
        type=int,
        default=20,
        help="Number of recent commits to check when --check-git is set (default: 20).",
    )
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    if not out_dir.is_absolute():
        out_dir = REPO_ROOT / out_dir

    content_dir = Path(args.content_dir)
    if not content_dir.is_absolute():
        content_dir = REPO_ROOT / content_dir

    all_ok = True

    # 1. Publish output cleanliness
    clean_errors = check_publish_cleanliness(out_dir)
    all_ok &= report_section("1. Publish output cleanliness", clean_errors, f"dir={out_dir.name}/")
    if not out_dir.exists() or not out_dir.is_dir():
        return 1

    # 2. Syntax & data integrity
    inspectors, html_errors = inspect_html_files(out_dir)
    json_errors = check_json_files(out_dir)
    js_errors, js_warn = check_js_files(out_dir)
    video_count, video_errors = check_video_data(content_dir, out_dir)
    syntax_errors = html_errors + json_errors + js_errors + video_errors
    js_count = len(list(out_dir.rglob("*.js")))
    json_count = len(list(out_dir.rglob("*.json")))
    detail = f"{len(inspectors)} HTML, {js_count} JS, {json_count} JSON, {video_count} videos"
    if js_warn:
        detail += f"; WARN: {js_warn}"
    all_ok &= report_section("2. Syntax & data integrity", syntax_errors, detail)

    # 3. Relative path assets / dead links
    checked_links, link_errors = check_relative_links(out_dir, inspectors, args.base_path)
    all_ok &= report_section("3. Local asset links", link_errors, f"{checked_links} local refs verified")

    # 4. Anti-search-engine indexing (noindex)
    noindex_errors = check_noindex(out_dir, inspectors)
    all_ok &= report_section("4. Robots noindex meta", noindex_errors, f"{len(inspectors)} pages")

    # 5. Sensitive / local path leak scan
    scanned_files, leak_errors = check_sensitive_paths(out_dir)
    all_ok &= report_section("5. Local/sensitive path leak scan", leak_errors, f"{scanned_files} text files scanned")

    # 6. Git history Co-Authored-By check
    if args.check_git:
        git_errors = check_git_history(REPO_ROOT, args.git_commits)
        all_ok &= report_section(
            "6. Git commit history (no Claude/Anthropic Co-Authored-By)",
            git_errors,
            f"last {args.git_commits} commits",
        )
    else:
        print("[SKIP] 6. Git commit history (pass --check-git to enable)")

    if all_ok:
        print("\nALL SITE CHECKS PASSED.")
        return 0

    print("\nSITE CHECKS FAILED. Deployment blocked.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
