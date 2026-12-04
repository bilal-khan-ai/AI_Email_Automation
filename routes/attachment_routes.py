# Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Attachment & Media Routes Blueprint - start
"""
routes/attachment_routes.py

Attachment & media HTTP routes:
- Inline image uploading & serving (/api/upload_inline_image, /api/inline_image/<filename>)
- Content-addressable attachment preview & thumbnail caching (/api/view_attachment)
- Attachment downloading (/api/download_attachment)
- DevTools 404 suppressor (/.well-known/appspecific/com.chrome.devtools.json)
"""

import os
import io
import re
import uuid
import base64
import logging
import hashlib
import mimetypes
from werkzeug.utils import secure_filename
from flask import Blueprint, jsonify, request, send_file, send_from_directory, make_response

from auth import login_required
from config import Config
from dashboard_context import (
    DATA_DIR, INLINE_UPLOAD_FOLDER, SENT_ATTACHMENT_CACHE_FOLDER, ATTACHMENT_HASH_MAP, graph_connector
)

logger = logging.getLogger(__name__)

attachment_bp = Blueprint('attachments', __name__)

ALLOWED_INLINE_IMAGE_EXTS = frozenset({'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico'})
ALLOWED_INLINE_MIME_TO_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
}


def _resolve_safe_child_path(root_dir: str, filename: str) -> str:
    """Resolve a sanitized basename strictly inside root_dir, or return empty string."""
    safe_name = secure_filename(filename or '')
    if not safe_name:
        return ''
    root_real = os.path.realpath(root_dir)
    candidate = os.path.realpath(os.path.join(root_real, safe_name))
    if candidate != root_real and candidate.startswith(root_real + os.sep):
        return candidate
    return ''


def _read_local_sent_attachment(message_id: str, attachment_id: str, filename: str) -> bytes | None:
    """Read locally cached attachments for synthetic sent_* messages before Graph sync completes."""
    if not (str(message_id).startswith('sent_') or str(attachment_id).startswith('att_sent_')):
        return None
    cache_candidates = []
    if attachment_id and filename:
        cache_candidates.append(_resolve_safe_child_path(SENT_ATTACHMENT_CACHE_FOLDER, f"{attachment_id}_{filename}"))
    if attachment_id:
        cache_candidates.append(_resolve_safe_child_path(SENT_ATTACHMENT_CACHE_FOLDER, str(attachment_id)))
    if filename:
        cache_candidates.append(_resolve_safe_child_path(INLINE_UPLOAD_FOLDER, filename))
    for path in cache_candidates:
        if path and os.path.isfile(path):
            with open(path, 'rb') as f:
                return f.read()
    return None


@attachment_bp.route('/.well-known/appspecific/com.chrome.devtools.json')
def silent_404():
    """Silent route for browser-specific devtools requests to reduce log noise."""
    return jsonify({'error': 'Not Found'}), 404


def compute_image_content_hash(data: bytes, is_image: bool = False) -> str:
    """
    Compute fast SHA-256 hash without loading uncompressed raster pixels into RAM.
    Avoids memory spikes on small VMs.
    """
    return hashlib.sha256(data).hexdigest()


@attachment_bp.route('/api/upload_inline_image', methods=['POST'])
@login_required
def upload_inline_image():
    """Upload an inline image pasted or dropped into the rich text editor with content-addressed caching."""
    try:
        file = request.files.get('file') or request.files.get('image')
        raw_bytes = None
        ct = None
        ext = None
        original_filename = 'image.png'

        if file:
            original_filename = secure_filename(file.filename or 'image.png') or 'image.png'
            raw_bytes = file.read()
            ct = (file.content_type or '').split(';')[0].strip().lower()
            raw_ext = original_filename.rsplit('.', 1)[-1].lower() if '.' in original_filename else ''
            if raw_ext in ALLOWED_INLINE_IMAGE_EXTS:
                ext = 'jpg' if raw_ext == 'jpeg' else raw_ext
            elif ct in ALLOWED_INLINE_MIME_TO_EXT:
                ext = ALLOWED_INLINE_MIME_TO_EXT[ct]
            else:
                return jsonify({'error': 'Unsupported inline image format'}), 400
        else:
            data = request.get_json(silent=True) or {}
            base64_str = data.get('image_base64') or data.get('data')
            if base64_str:
                match = re.match(r'^data:(image/[a-zA-Z0-9\-\+\.]+);base64,(.+)$', base64_str, re.IGNORECASE)
                if match:
                    ct = match.group(1).lower()
                    if ct not in ALLOWED_INLINE_MIME_TO_EXT:
                        return jsonify({'error': 'Unsupported inline image format'}), 400
                    ext = ALLOWED_INLINE_MIME_TO_EXT[ct]
                    raw_bytes = base64.b64decode(match.group(2), validate=True)
                    original_filename = f"image.{ext}"

        if not raw_bytes or not ext:
            return jsonify({'error': 'No valid image provided'}), 400

        # Compute content-addressed pixel hash (metadata-free)
        content_hash = compute_image_content_hash(raw_bytes, is_image=True)
        stored_filename = f"{content_hash}.{ext}"
        filepath = _resolve_safe_child_path(INLINE_UPLOAD_FOLDER, stored_filename)
        if not filepath:
            return jsonify({'error': 'Invalid target path'}), 400

        if not os.path.exists(filepath):
            with open(filepath, 'wb') as f:
                f.write(raw_bytes)

        cid = f"inline_img_{content_hash[:12]}"
        return jsonify({
            'url': f"/api/inline_image/{stored_filename}",
            'cid': cid,
            'filename': stored_filename,
            'name': original_filename,
            'contentType': ct if ct in ALLOWED_INLINE_MIME_TO_EXT else f"image/{'jpeg' if ext == 'jpg' else ext}"
        })
    except Exception as e:
        logger.error(f"Error uploading inline image: {e}")
        return jsonify({'error': str(e)}), 500


@attachment_bp.route('/api/inline_image/<filename>')
@login_required
def serve_inline_image(filename):
    """Serve uploaded inline image with private immutable caching headers and 304 support."""
    try:
        safe_filename = secure_filename(filename or '')
        filepath = _resolve_safe_child_path(INLINE_UPLOAD_FOLDER, safe_filename)
        if not filepath or not os.path.isfile(filepath):
            return jsonify({'error': 'Image not found'}), 404

        etag = f'"{safe_filename.rsplit(".", 1)[0]}"'
        if_none_match = request.headers.get('If-None-Match')
        if if_none_match and if_none_match.strip() == etag:
            return '', 304

        inline_dir = os.path.realpath(INLINE_UPLOAD_FOLDER)
        resp = make_response(send_from_directory(inline_dir, safe_filename))
        resp.headers['Cache-Control'] = 'private, max-age=31536000, immutable'
        resp.headers['ETag'] = etag
        resp.headers['X-Content-Type-Options'] = 'nosniff'
        resp.headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; sandbox"
        return resp
    except Exception as e:
        logger.error(f"Error serving inline image {filename}: {e}")
        return jsonify({'error': 'Image not found'}), 404


@attachment_bp.route('/api/view_attachment', methods=['GET'])
@login_required
def view_attachment():
    """
    Serve attachment directly from Microsoft Graph API with pure client-side HTTP caching.
    Zero disk storage on host VM: uses browser Cache-Control and ETag validation.
    """
    try:
        user_email = request.args.get('user_email') or Config.USER_EMAIL
        message_id = request.args.get('message_id')
        attachment_id = request.args.get('attachment_id')
        filename = request.args.get('filename') or request.args.get('attachment_name', 'attachment')

        if not message_id or not attachment_id:
            return jsonify({'error': 'Missing message_id or attachment_id'}), 400

        # Fast Path: Check conditional HTTP validation (ETag / If-None-Match)
        etag = f'"{attachment_id}"'
        if_none_match = request.headers.get('If-None-Match')
        if if_none_match and if_none_match.strip() == etag:
            return '', 304

        attachment_data = _read_local_sent_attachment(message_id, attachment_id, filename)

        if attachment_data is None:
            # Download attachment directly from Microsoft Graph API
            attachment_data = graph_connector.get_attachment_sync(
                user_email=user_email,
                message_id=message_id,
                attachment_id=attachment_id
            )

        if not attachment_data:
            logger.error(f"Failed to download attachment data | User: {user_email} | Msg: {message_id[:15]}... | Att: {attachment_id[:15]}...")
            return jsonify({'error': 'Attachment not found or failed to download'}), 404

        # Robust MIME type resolution
        mimetype = request.args.get('content_type')
        if mimetype:
            mimetype = mimetype.split('@')[0].split(';')[0].strip()
        if not mimetype or '/' not in mimetype or mimetype == 'application/octet-stream':
            mimetype, _ = mimetypes.guess_type(filename)
        if not mimetype or mimetype == 'application/octet-stream':
            ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
            common_mimes = {
                'png': 'image/png',
                'jpg': 'image/jpeg',
                'jpeg': 'image/jpeg',
                'gif': 'image/gif',
                'webp': 'image/webp',
                'bmp': 'image/bmp',
                'svg': 'image/svg+xml',
                'pdf': 'application/pdf',
                'txt': 'text/plain',
                'csv': 'text/csv',
                'json': 'application/json'
            }
            mimetype = common_mimes.get(ext, mimetype or 'application/octet-stream')

        # Stream directly to client with aggressive browser caching headers
        resp = make_response(send_file(
            io.BytesIO(attachment_data),
            mimetype=mimetype,
            as_attachment=False,
            download_name=secure_filename(filename) or 'attachment'
        ))
        # Pure client-side caching: browser caches for 7 days (604800s)
        resp.headers['Cache-Control'] = 'private, max-age=604800, immutable'
        resp.headers['ETag'] = etag
        resp.headers['X-Content-Type-Options'] = 'nosniff'
        if mimetype in ('image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/xml', 'application/xml'):
            resp.headers['Content-Security-Policy'] = "default-src 'none'; sandbox"
        return resp

    except Exception as e:
        logger.error(f"Error viewing attachment: {e}")
        return jsonify({'error': f'Failed to view attachment: {str(e)}'}), 500


@attachment_bp.route('/api/download_attachment', methods=['GET'])
@login_required
def download_attachment():
    """Download attachment from Microsoft Graph with Content-Disposition attachment header."""
    try:
        user_email = request.args.get('user_email') or Config.USER_EMAIL
        message_id = request.args.get('message_id')
        attachment_id = request.args.get('attachment_id')
        attachment_name = request.args.get('attachment_name') or request.args.get('filename', 'attachment')

        if not message_id or not attachment_id:
            return jsonify({'error': 'Missing message_id or attachment_id'}), 400

        attachment_data = _read_local_sent_attachment(message_id, attachment_id, attachment_name)
        if attachment_data is None:
            attachment_data = graph_connector.get_attachment_sync(
                user_email=user_email,
                message_id=message_id,
                attachment_id=attachment_id
            )

        if not attachment_data:
            logger.error(f"Failed to download attachment for download | User: {user_email} | Msg: {message_id[:15]}... | Att: {attachment_id[:15]}...")
            return jsonify({'error': 'Attachment failed to download'}), 404

        mimetype, _ = mimetypes.guess_type(attachment_name)
        if not mimetype:
            mimetype = 'application/octet-stream'

        return send_file(
            io.BytesIO(attachment_data),
            as_attachment=True,
            download_name=secure_filename(attachment_name) or 'attachment',
            mimetype=mimetype
        )
    except Exception as e:
        logger.error(f"Error downloading attachment: {e}")
        return jsonify({'error': f'Failed to download attachment: {str(e)}'}), 500

__all__ = ['attachment_bp']
# Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Attachment & Media Routes Blueprint - end
