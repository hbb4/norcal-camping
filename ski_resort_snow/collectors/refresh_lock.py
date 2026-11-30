"""One data refresh at a time across processes (the server's own scheduler and the cron job).

Both write data/live_snow_data.json and data/models/; the lock is an flock on data/.refresh.lock,
taken without waiting: whoever finds it held skips this round (the other refresh is producing the
same data). The lock is released when the process exits, even after a crash.
"""

import fcntl
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Optional
import json


@contextmanager
def refresh_lock(data_dir: Path) -> Iterator[bool]:
    """with refresh_lock(dir) as got: ...  got is False when another refresh holds it."""
    path = Path(data_dir) / ".refresh.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    f = open(path, "w")
    try:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)
    finally:
        f.close()


def data_age_s(data_path: Path, now: Optional[datetime] = None) -> Optional[float]:
    """Seconds since the dataset at data_path was generated (None when missing or unreadable)."""
    try:
        with open(data_path, "r", encoding="utf-8") as fh:
            ts = json.load(fh).get("metadata", {}).get("generated_at_utc")
        t = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        return ((now or datetime.now(timezone.utc)) - t).total_seconds()
    except Exception:
        return None
