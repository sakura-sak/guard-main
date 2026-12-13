"""
Загрузка папки PDF и DOCX в Антиплагиат через POST /api/upload.

Все файлы записываются на аккаунт, под которым скрипт вошёл.
Чужая сдача потом сравнивается с этой папкой. Работы одного аккаунта
между собой не сравниваются.

На одном аккаунте в очереди может быть только одна работа. Скрипт ждёт,
пока проверка текущего файла закончится, и только потом отправляет следующий.

Пример:
  python scripts/bulk-upload.py --user admin --password secret --category lab
  Скрипт сам спросит путь к папке.

Повторный запуск пропускает файлы, которые уже есть в bulk-upload-state.json.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import time
import uuid
import zipfile
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener
from xml.etree import ElementTree

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
ALLOWED = {".pdf", ".docx"}
CATEGORIES = ("lab", "practice", "ipr", "coursework", "diploma")


def extract_docx(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        xml = archive.read("word/document.xml")
    root = ElementTree.fromstring(xml)
    parts = [node.text for node in root.iter(W_NS + "t") if node.text]
    return "\n".join(parts)


def extract_pdf(path: Path) -> str:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise SystemExit("Для PDF нужен пакет pypdf: pip install pypdf") from exc
    reader = PdfReader(str(path))
    return "\n".join((page.extract_text() or "") for page in reader.pages)


def extract_text(path: Path) -> str:
    if path.suffix.lower() == ".docx":
        return extract_docx(path)
    if path.suffix.lower() == ".pdf":
        return extract_pdf(path)
    raise ValueError(f"Формат не поддерживается: {path.name}")


class Client:
    def __init__(self, base_url: str) -> None:
        self.base = base_url.rstrip("/")
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(self, method: str, path: str, data: bytes | None = None, headers: dict | None = None) -> tuple[int, dict]:
        req = Request(self.base + path, data=data, headers=headers or {}, method=method)
        try:
            with self.opener.open(req, timeout=120) as response:
                raw = response.read()
                code = response.status
        except HTTPError as exc:
            raw = exc.read()
            code = exc.code
        if not raw:
            return code, {}
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            body = {"error": raw.decode("utf-8", errors="replace")[:500]}
        return code, body if isinstance(body, dict) else {"data": body}

    def login(self, username: str, password: str) -> None:
        code, body = self.request(
            "POST",
            "/api/auth/login",
            json.dumps({"username": username, "password": password}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        if code != 200 or not body.get("success"):
            raise SystemExit(f"Вход не удался ({code}): {body.get('error') or body}")

    def upload(self, path: Path, title: str, content: str, category: str) -> tuple[int, dict]:
        boundary = "----Antiplagiat" + uuid.uuid4().hex
        suffix = path.suffix.lower()
        mime = "application/pdf" if suffix == ".pdf" else mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        document_type = "pdf" if suffix == ".pdf" else "word"
        file_bytes = path.read_bytes()

        def field(name: str, value: str) -> bytes:
            return (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")

        body = b"".join(
            [
                field("title", title),
                field("content", content),
                field("category", category),
                field("document_type", document_type),
                (
                    f"--{boundary}\r\n"
                    f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
                    f"Content-Type: {mime}\r\n\r\n"
                ).encode("utf-8"),
                file_bytes,
                b"\r\n",
                f"--{boundary}--\r\n".encode("utf-8"),
            ]
        )
        return self.request(
            "POST",
            "/api/upload",
            body,
            {"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )

    def analysis(self, document_id: int) -> tuple[int, dict]:
        return self.request("GET", f"/api/documents/{document_id}/analysis")

def load_state(path: Path) -> dict:
    if not path.exists():
        return {"files": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def save_state(path: Path, state: dict) -> None:
    path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def file_key(path: Path, root: Path) -> str:
    stat = path.stat()
    rel = path.relative_to(root).as_posix()
    return f"{rel}|{stat.st_size}|{stat.st_mtime_ns}"


def collect_files(root: Path) -> list[Path]:
    files = [path for path in root.rglob("*") if path.is_file() and path.suffix.lower() in ALLOWED]
    return sorted(files)


def check_finished(body: dict) -> bool:
    document_status = body.get("documentStatus") or ""
    job_status = body.get("jobStatus") or ""
    if document_status in ("draft", "final", "failed", "archived"):
        return True
    return job_status in ("completed", "failed")


def wait_until_done(client: Client, document_id: int, username: str, password: str, poll: float) -> str:
    print(f"жду окончания проверки документа {document_id}")
    announced = False
    while True:
        code, body = client.analysis(document_id)
        if code == 401:
            client.login(username, password)
            continue
        if check_finished(body):
            status = body.get("documentStatus") or body.get("jobStatus") or "готово"
            print(f"документ {document_id}: {status}")
            return str(status)
        if not announced:
            print(f"документ {document_id} ещё в очереди, следующая проверка через {poll:g} с")
            announced = True
        time.sleep(poll)


def upload_all(
    client: Client,
    root: Path,
    category: str,
    state: dict,
    state_path: Path,
    pause: float,
    poll: float,
    username: str,
    password: str,
) -> None:
    files = collect_files(root)
    print(f"Файлов PDF/DOCX: {len(files)}")
    for index, path in enumerate(files, start=1):
        key = file_key(path, root)
        previous = state["files"].get(key)
        if previous and previous.get("documentId"):
            print(f"[{index}/{len(files)}] уже загружен {path.name} -> {previous['documentId']}")
            continue
        try:
            text = extract_text(path).strip()
        except Exception as exc:
            state["files"][key] = {"file": str(path), "error": f"текст не извлечён: {exc}"}
            save_state(state_path, state)
            print(f"[{index}/{len(files)}] пропуск {path.name}: {exc}")
            continue
        if len(text) < 50:
            state["files"][key] = {"file": str(path), "error": "меньше 50 символов текста"}
            save_state(state_path, state)
            print(f"[{index}/{len(files)}] пропуск {path.name}: мало текста")
            continue
        while True:
            code, body = client.upload(path, path.stem, text, category)
            document = body.get("document") if isinstance(body.get("document"), dict) else {}
            document_id = document.get("id") or body.get("documentId")
            if code == 409 or body.get("code") == "ACTIVE_JOB_EXISTS":
                print(f"[{index}/{len(files)}] у аккаунта уже есть работа в очереди, жду {poll:g} с")
                time.sleep(poll)
                continue
            break
        if code not in (200, 202) or not document_id:
            state["files"][key] = {"file": str(path), "error": body.get("error") or body, "http": code}
            save_state(state_path, state)
            print(f"[{index}/{len(files)}] ошибка {path.name}: {code} {body.get('error') or body}")
            continue
        state["files"][key] = {
            "file": str(path),
            "documentId": int(document_id),
            "status": "uploaded",
        }
        save_state(state_path, state)
        print(f"[{index}/{len(files)}] {path.name} -> документ {document_id}")
        status = wait_until_done(client, int(document_id), username, password, poll)
        state["files"][key]["status"] = status
        save_state(state_path, state)
        if pause:
            time.sleep(pause)


def resolve_folder(raw: str) -> Path:
    text = raw.strip().strip('"').strip("'")
    return Path(text).expanduser()


def ask_folder() -> Path:
    while True:
        raw = input("Путь к папке с PDF и DOCX: ")
        if not raw.strip():
            print("Введите путь.")
            continue
        root = resolve_folder(raw)
        if root.is_dir():
            print(f"Папка: {root}")
            return root
        print(f"Папка не найдена: {root}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Массовая загрузка работ в Антиплагиат")
    parser.add_argument("--dir", help="Папка с PDF и DOCX. Если не указана, скрипт спросит её")
    parser.add_argument("--base-url", default="http://localhost:3000")
    parser.add_argument("--user", required=True)
    parser.add_argument("--password", required=True)
    parser.add_argument("--category", default="lab", choices=CATEGORIES)
    parser.add_argument("--state", default="bulk-upload-state.json")
    parser.add_argument("--pause", type=float, default=0, help="Дополнительная пауза после каждой проверки, секунды")
    parser.add_argument("--poll", type=float, default=15, help="Как часто спрашивать, закончилась ли проверка, секунды")
    args = parser.parse_args()

    root = resolve_folder(args.dir) if args.dir else ask_folder()
    if not root.is_dir():
        raise SystemExit(f"Папка не найдена: {root}")

    state_path = Path(args.state)
    state = load_state(state_path)
    client = Client(args.base_url)
    client.login(args.user, args.password)
    upload_all(
        client,
        root,
        args.category,
        state,
        state_path,
        args.pause,
        args.poll,
        args.user,
        args.password,
    )

    done = sum(1 for item in state["files"].values() if item.get("documentId"))
    failed = sum(1 for item in state["files"].values() if item.get("error") or item.get("status") == "failed")
    print(f"Готово. В журнале {done} загрузок, ошибок {failed}. Журнал: {state_path.resolve()}")


if __name__ == "__main__":
    try:
        main()
    except URLError as exc:
        sys.exit(f"Сайт недоступен: {exc.reason}")
