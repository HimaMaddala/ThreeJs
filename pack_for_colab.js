import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Packs the project cleanly into jungle_colab_upload.zip (POSIX forward-slash paths for Linux Colab),
// excluding node_modules/, frames*/, dist/, renders/, .git/, *.mp4, audio/vo/, and previous zip archives.

const root = path.resolve('.');
const outZip = path.resolve('jungle_colab_upload.zip');

const pyScript = `
import os, zipfile

root = r"${root}"
out_zip = r"${outZip}"

exclude_dirs = {"node_modules", "dist", "renders", ".git", "__pycache__"}
exclude_ext = {".mp4", ".zip"}

def should_skip_dir(rel_parts):
    for p in rel_parts:
        if p in exclude_dirs or p.startswith("frames"):
            return True
    if len(rel_parts) >= 2 and rel_parts[0] == "audio" and rel_parts[1] == "vo":
        return True
    return False

count = 0
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root)
        rel_parts = [] if rel_dir == "." else rel_dir.replace("\\\\", "/").split("/")
        if should_skip_dir(rel_parts):
            dirnames[:] = []
            continue
        # Prune excluded subdirectories early
        dirnames[:] = [
            d for d in sorted(dirnames)
            if not should_skip_dir(rel_parts + [d])
        ]
        for fn in sorted(filenames):
            if fn.endswith(tuple(exclude_ext)) or fn == "jungle_colab_upload.zip":
                continue
            full = os.path.join(dirpath, fn)
            arcname = fn if rel_dir == "." else (rel_dir.replace("\\\\", "/") + "/" + fn)
            zf.write(full, arcname)
            count += 1

size_mb = os.path.getsize(out_zip) / (1024 * 1024)
print(f"Packed {count} files -> {out_zip} ({size_mb:.2f} MB)")
`;

if (fs.existsSync(outZip)) fs.unlinkSync(outZip);
execFileSync('python', ['-c', pyScript], { stdio: 'inherit' });
