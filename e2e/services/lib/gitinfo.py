"""Read-only git access for the drift tier.

Only `git fetch` (which updates remote-tracking refs inside .git and nothing else) and read commands are
used. Arguments are always a list (no shell), prompts are disabled, and every call has a timeout.
"""
from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass, field
from datetime import datetime


class GitError(RuntimeError):
    pass


@dataclass
class Commit:
    sha: str
    when: datetime  # committer date; for a GitHub merge this is the moment of the merge
    subject: str
    files: list[str] = field(default_factory=list)


def _run(args: list[str], cwd: str, timeout: int = 90) -> subprocess.CompletedProcess:
    # Inherit the environment: an ssh remote needs SSH_AUTH_SOCK. Prompts are disabled so a fetch can never hang.
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    return subprocess.run(["git", "-c", "core.quotepath=false", *args], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env)


class Git:
    def __init__(self, path: str, runner=_run):
        self.path = path
        self._run = runner
        self._fetched: dict[str, str | None] = {}

    def _git(self, *args: str, ok=(0,)) -> str:
        p = self._run(list(args), self.path)
        if p.returncode not in ok:
            raise GitError(f"git {args[0]} failed: {(p.stderr or p.stdout).strip()[:200]}")
        return p.stdout

    def fetch(self, *refs: str) -> str | None:
        """Update origin/<ref>. Returns None on success, or a short error. Each ref is fetched once."""
        key = ",".join(refs)
        if key not in self._fetched:
            try:
                self._git("fetch", "--quiet", "origin", *refs)
                self._fetched[key] = None
            except (GitError, subprocess.TimeoutExpired, OSError) as e:
                self._fetched[key] = str(e)[:200]
        return self._fetched[key]

    def resolve(self, ref: str) -> str | None:
        p = self._run(["rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], self.path)
        return p.stdout.strip() or None if p.returncode == 0 else None

    def show(self, ref: str, path: str) -> str | None:
        p = self._run(["show", f"{ref}:{path}"], self.path)
        return p.stdout if p.returncode == 0 else None

    def is_ancestor(self, ancestor: str, descendant: str) -> bool:
        return self._run(["merge-base", "--is-ancestor", ancestor, descendant], self.path).returncode == 0

    def commits_since(self, ref: str, since: datetime) -> list[Commit]:
        """First-parent history of `ref` newer than `since`, newest first, with the files each one changed.

        First-parent is what the deploy pipeline reads too: a merged PR is one entry, with all of its files.
        """
        out = self._git("log", "--first-parent", "-m", "--name-only", "--no-renames", f"--since={since.isoformat()}", "--format=%x01%H%x09%cI%x09%s", ref)
        return parse_log(out)

    def between(self, base: str, head: str) -> list[Commit]:
        """First-parent commits reachable from head but not from base, newest first."""
        out = self._git("log", "--first-parent", "-m", "--name-only", "--no-renames", "--format=%x01%H%x09%cI%x09%s", f"{base}..{head}")
        return parse_log(out)


def parse_log(text: str) -> list[Commit]:
    commits: list[Commit] = []
    for block in text.split("\x01"):
        block = block.strip("\n")
        if not block:
            continue
        head, _, rest = block.partition("\n")
        parts = head.split("\t", 2)
        if len(parts) < 3:
            continue
        sha, when, subject = parts
        files = [f for f in rest.split("\n") if f.strip()]
        commits.append(Commit(sha=sha, when=datetime.fromisoformat(when), subject=subject, files=files))
    return commits
