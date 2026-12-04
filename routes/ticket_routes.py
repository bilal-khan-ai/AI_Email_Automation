# Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Ticket Management Blueprint - start
"""
routes/ticket_routes.py

Ticket lifecycle HTTP routes:
- Ticket list & details retrieval (/api/tickets, /api/get_ticket/<ticket_id>)
- Ticket messages thread retrieval (/api/ticket_messages/<ticket_id>)
- Ticket editing, self-assignment, status toggling (/api/update_ticket, /api/take_ticket, /api/toggle_ticket_status)
- Customer email response delivery (/api/send_to_customer)
- Search tickets (/api/search)
- Synchronous AI draft regeneration (/api/regenerate_ai_sync)
"""

import os
import re
import html
import uuid
import base64
import logging
from email.utils import parseaddr
from datetime import datetime, timezone
from werkzeug.utils import secure_filename
from flask import Blueprint, jsonify, request, session
from bs4 import BeautifulSoup

import auth
from auth import login_required, get_current_user
from config import Config
from dashboard_context import (
    sql_logger, graph_connector, user_locks, normalize_legacy_status,
    calculate_stats, get_ai_agent, get_experience_db, get_documentation_db,
    get_socketio, extract_inline_images, SENT_ATTACHMENT_CACHE_FOLDER
)
from services.connectors.graph_connector import ParentMessageNotFoundError

logger = logging.getLogger(__name__)

ticket_bp = Blueprint('tickets', __name__)

_EMAIL_ADDR_RE = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+"
)
_FREE_EMAIL_DOMAINS = frozenset({
    'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
    'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'aol.com',
    'protonmail.com', 'proton.me'
})


def _extract_email_addresses(raw_value: str) -> list:
    """Extract normalized lowercase email addresses from a header or comma-separated string."""
    if not raw_value or not isinstance(raw_value, str):
        return []
    matches = _EMAIL_ADDR_RE.findall(raw_value)
    if matches:
        return list(dict.fromkeys(m.strip().lower() for m in matches))
    _, addr = parseaddr(raw_value)
    return [addr.strip().lower()] if addr and '@' in addr else []


def _domain_matches(domain: str, allowed_domains: set) -> bool:
    """Return True if domain exactly matches or is a subdomain of any domain in allowed_domains."""
    if not domain or not allowed_domains:
        return False
    return domain in allowed_domains or any(domain.endswith(f'.{d}') for d in allowed_domains)


def _resolve_customer_domains(customer_email: str, client_groups: list, internal_domain: str) -> tuple:
    """Resolve the customer's authorized domain set and freemail flag from client groups."""
    addrs = _extract_email_addresses(customer_email)
    primary_email = addrs[0] if addrs else ''
    customer_domain = primary_email.split('@')[-1] if '@' in primary_email else ''
    internal_norm = (internal_domain or '').strip().lower()

    matched_domains = set()
    matched_group = False
    if customer_domain and customer_domain != internal_norm:
        for group in client_groups or []:
            raw_domains = (group.get('domains') or '').split(',')
            group_domains = {
                d.strip().lower() for d in raw_domains
                if d.strip() and d.strip().lower() != internal_norm
            }
            if _domain_matches(customer_domain, group_domains):
                matched_domains.update(group_domains)
                matched_group = True

        if not matched_domains:
            matched_domains.add(customer_domain)

    is_freemail = bool(customer_domain in _FREE_EMAIL_DOMAINS and not matched_group)
    return primary_email, matched_domains, is_freemail


def select_customer_reply_parent(
    ticket: dict,
    messages: list,
    client_groups: list = None,
    internal_domain: str = 'greenwaresolutions.com'
):
    """
    Select the latest Graph API message_id safe for customer-facing reply threading.

    Never selects internal-only team emails (which would cause Graph createReply/reply
    to quote internal discussions to the customer). Matches the latest real Graph message
    that either has a customer-domain recipient in To: or is an inbound customer email.
    """
    if not messages:
        return None

    primary_email, customer_domains, is_freemail = _resolve_customer_domains(
        (ticket or {}).get('customer_email') or '',
        client_groups or [],
        internal_domain
    )

    def _is_customer_addr(addr: str) -> bool:
        if not addr or '@' not in addr:
            return False
        domain = addr.split('@')[-1].lower()
        if domain == (internal_domain or '').strip().lower():
            return False
        if is_freemail:
            return addr.lower() == primary_email
        if customer_domains:
            return _domain_matches(domain, customer_domains)
        return True

    for msg in reversed(messages):
        msg_id = msg.get('message_id')
        if not msg_id or str(msg_id).startswith('sent_'):
            continue

        to_addrs = _extract_email_addresses(msg.get('to_email') or msg.get('to') or '')
        sender_addrs = _extract_email_addresses(msg.get('sender') or '')

        has_customer_in_to = any(_is_customer_addr(addr) for addr in to_addrs)
        is_inbound_customer = (not bool(msg.get('is_internal'))) and any(
            _is_customer_addr(addr) for addr in sender_addrs
        )

        if has_customer_in_to or is_inbound_customer:
            return msg_id

    return None


def resolve_reply_parent_message_id(
    ticket: dict,
    messages: list,
    requested_parent_id: str = None,
    client_groups: list = None,
    internal_domain: str = 'greenwaresolutions.com'
):
    """
    Resolve the Graph API parent_message_id for a reply.

    If the agent explicitly selected a valid non-synthetic message_id belonging to
    this ticket thread, honor that selection; otherwise fall back to the automatic
    customer-domain parent selection.
    """
    clean_requested = (requested_parent_id or '').strip()
    if clean_requested and not clean_requested.startswith('sent_'):
        valid_ids = {
            str(m.get('message_id'))
            for m in (messages or [])
            if m.get('message_id') and not str(m.get('message_id')).startswith('sent_')
        }
        if clean_requested in valid_ids:
            return clean_requested

    return select_customer_reply_parent(
        ticket=ticket,
        messages=messages,
        client_groups=client_groups,
        internal_domain=internal_domain
    )


@ticket_bp.route('/api/tickets')
@login_required
def get_tickets():
    """Get tickets with normalized statuses, filtered for staff if applicable."""
    user = get_current_user()
    
    # We fetch all active tickets for everyone, trusting the UI to filter by default 
    # to "My Tickets" for staff users.
    tickets = sql_logger.get_active_tickets()

    # Normalize statuses and add lock information
    for ticket in tickets:
        ticket['status'] = normalize_legacy_status(ticket.get('status'))
        ticket_id = ticket.get('ticket_id')
        if ticket_id in user_locks:
            ticket['locked_by'] = user_locks[ticket_id]['user_id']
            ticket['locked_by_username'] = user_locks[ticket_id].get('username')
            ticket['locked_at'] = user_locks[ticket_id]['locked_at']
        else:
            ticket['locked_by'] = None
            ticket['locked_by_username'] = None

    # Calculate statistics
    stats = calculate_stats(tickets)

    return jsonify({
        'tickets': tickets,
        'stats': stats
    })


@ticket_bp.route('/api/get_ticket/<ticket_id>')
@login_required
def get_ticket_details(ticket_id):
    """Get full details for a specific ticket."""
    ticket = sql_logger.get_ticket_by_id(ticket_id)
    if ticket:
        ticket['status'] = normalize_legacy_status(ticket.get('status'))
        if ticket_id in user_locks:
            ticket['locked_by'] = user_locks[ticket_id]['user_id']
            ticket['locked_by_username'] = user_locks[ticket_id].get('username')
            ticket['locked_at'] = user_locks[ticket_id]['locked_at']
        else:
            ticket['locked_by'] = None
            ticket['locked_by_username'] = None
        return jsonify(ticket)
    return jsonify({'error': 'Ticket not found'}), 404


@ticket_bp.route('/api/ticket_messages/<ticket_id>')
@login_required
def get_ticket_messages(ticket_id):
    """Get all messages for a specific ticket thread along with the default reply target."""
    messages = sql_logger.get_thread_messages(ticket_id)
    ticket = sql_logger.get_ticket_by_id(ticket_id)
    client_groups = sql_logger.get_client_groups() or []
    internal_domain = (
        Config.USER_EMAIL.split('@')[-1].lower()
        if Config.USER_EMAIL and '@' in Config.USER_EMAIL
        else 'greenwaresolutions.com'
    )
    default_reply_message_id = select_customer_reply_parent(
        ticket=ticket,
        messages=messages,
        client_groups=client_groups,
        internal_domain=internal_domain
    )

    # Mark ticket as read when thread is viewed
    was_unread = sql_logger.mark_ticket_as_read(ticket_id)
    if was_unread:
        sio = get_socketio()
        if sio:
            sio.emit('ticket_updated', {
                'ticket_id': ticket_id,
                'updated_by': session.get('user_id')
            })

    return jsonify({
        'messages': messages,
        'default_reply_message_id': default_reply_message_id
    })


@ticket_bp.route('/api/update_ticket', methods=['POST'])
@login_required
def update_ticket():
    """
    Update a ticket's AI draft and assignment.
    IMPORTANT: This does NOT change ticket status. Status is only changed via /api/toggle_ticket_status.
    """
    data = request.json or {}
    ticket_db_id = data.get('row_number')  # Primary key id
    ticket_id = data.get('ticket_id')
    user_id = session.get('user_id')
    
    if not ticket_db_id:
        return jsonify({'error': 'Row number required'}), 400

    # Check if ticket is locked by another user
    if ticket_id in user_locks and user_locks[ticket_id]['user_id'] != user_id:
        return jsonify({
            'error': 'Ticket is being edited by another user',
            'locked_by': user_locks[ticket_id]['user_id']
        }), 423

    # Prepare update payload
    update_payload = {
        'ai_draft': data.get('ai_response'),
        'last_updated': datetime.now(timezone.utc).isoformat()
    }
    
    actor_username = session.get('user', {}).get('username', 'system')
    target_assignee = data.get('assigned_to') or actor_username
    update_payload['assigned_to'] = target_assignee

    success = sql_logger.update_ticket_fields(ticket_db_id, update_payload, actor=actor_username)
    
    if success:
        sio = get_socketio()
        if sio:
            sio.emit('ticket_updated', {
                'ticket_id': ticket_id,
                'row_number': ticket_db_id,
                'updated_by': user_id
            })
        
        return jsonify({'success': True, 'message': 'Ticket updated successfully'})
    else:
        return jsonify({
            'error': 'Failed to save ticket',
            'details': f'No ticket found with id={ticket_db_id}'
        }), 500


@ticket_bp.route('/api/take_ticket', methods=['POST'])
@login_required
def take_ticket():
    """Manually take a ticket (assign to self) or update assignment/co-worker."""
    data = request.json or {}
    ticket_db_id = data.get('row_number')
    ticket_id = data.get('ticket_id')
    actor_username = session.get('user', {}).get('username', 'system')
    
    if not ticket_db_id or not ticket_id:
        return jsonify({'error': 'Missing ticket identifiers'}), 400
        
    update_payload = {
        'last_updated': datetime.now(timezone.utc).isoformat()
    }

    # Only modify assigned_to if explicitly provided OR if this is a pure "Take Ticket" action
    is_pure_take = ('assigned_to' not in data and 'co_worker' not in data and 'co_worker_time_limit' not in data)
    if 'assigned_to' in data:
        update_payload['assigned_to'] = data['assigned_to'] or 'Unassigned'
    elif is_pure_take:
        update_payload['assigned_to'] = actor_username

    if 'co_worker' in data:
        update_payload['co_worker'] = data['co_worker'] or None
    if 'co_worker_time_limit' in data:
        update_payload['co_worker_time_limit'] = data['co_worker_time_limit'] or None

    current_ticket = sql_logger.get_ticket_by_id(ticket_id) or {}

    def _norm_assign(val):
        if not val or str(val).strip().lower() in ('', 'none', 'unassigned'):
            return 'Unassigned'
        return str(val).strip()

    def _norm_cw(val):
        if not val or str(val).strip().lower() in ('', 'none'):
            return None
        return str(val).strip()

    is_noop = True
    if 'assigned_to' in update_payload:
        if _norm_assign(current_ticket.get('assigned_to')) != _norm_assign(update_payload['assigned_to']):
            is_noop = False
    if 'co_worker' in update_payload:
        if _norm_cw(current_ticket.get('co_worker')) != _norm_cw(update_payload['co_worker']):
            is_noop = False
    if 'co_worker_time_limit' in update_payload:
        curr_tl = str(current_ticket.get('co_worker_time_limit') or '')
        new_tl = str(update_payload['co_worker_time_limit'] or '')
        if curr_tl != new_tl:
            is_noop = False

    if is_noop and ('assigned_to' in update_payload or 'co_worker' in update_payload or 'co_worker_time_limit' in update_payload):
        return jsonify({
            'success': True,
            'noop': True,
            'assigned_to': current_ticket.get('assigned_to', 'Unassigned'),
            'co_worker': current_ticket.get('co_worker'),
            'co_worker_time_limit': current_ticket.get('co_worker_time_limit')
        })
    
    success = sql_logger.update_ticket_fields(ticket_db_id, update_payload, actor=actor_username)
    
    if success:
        current_ticket = sql_logger.get_ticket_by_id(ticket_id) or {}
        assigned_to_val = current_ticket.get('assigned_to', update_payload.get('assigned_to', 'Unassigned'))
        coworker_val = current_ticket.get('co_worker', update_payload.get('co_worker'))
        timelimit_val = current_ticket.get('co_worker_time_limit', update_payload.get('co_worker_time_limit'))

        sio = get_socketio()
        if sio:
            sio.emit('ticket_updated', {
                'ticket_id': ticket_id,
                'row_number': ticket_db_id,
                'updated_by': session.get('user_id'),
                'assigned_to': assigned_to_val,
                'co_worker': coworker_val,
                'co_worker_time_limit': timelimit_val.isoformat() if hasattr(timelimit_val, 'isoformat') else timelimit_val
            })
        coworker_time_limit_out = timelimit_val.isoformat() if hasattr(timelimit_val, 'isoformat') else timelimit_val
        return jsonify({
            'success': True,
            'assigned_to': assigned_to_val,
            'co_worker': coworker_val,
            'co_worker_time_limit': coworker_time_limit_out
        })
    else:
        return jsonify({'error': 'Failed to update assignment'}), 500


@ticket_bp.route('/api/update_running_title', methods=['POST'])
@login_required
def update_running_title():
    """Update or remove a ticket's running title."""
    user = session.get('user', {})
    if user.get('role') not in ('admin', 'staff'):
        return jsonify({'error': 'Unauthorized: Only support staff and administrators can update running title'}), 403

    data = request.json or {}
    ticket_db_id = data.get('row_number')
    ticket_id = data.get('ticket_id')
    raw_title = data.get('running_title')

    if not ticket_db_id or not ticket_id:
        return jsonify({'error': 'Missing ticket identifiers'}), 400

    user_id = session.get('user_id')
    if ticket_id in user_locks and user_locks[ticket_id]['user_id'] != user_id:
        return jsonify({
            'error': 'Ticket is being edited by another user',
            'locked_by': user_locks[ticket_id]['user_id']
        }), 423

    sanitized_title = raw_title.strip() if isinstance(raw_title, str) and raw_title.strip() else None
    if sanitized_title and len(sanitized_title) > 200:
        sanitized_title = sanitized_title[:200]

    actor_username = user.get('username', 'system')
    update_payload = {'running_title': sanitized_title}

    success = sql_logger.update_ticket_fields(ticket_db_id, update_payload, actor=actor_username)
    if success:
        sio = get_socketio()
        if sio:
            sio.emit('ticket_updated', {
                'ticket_id': ticket_id,
                'row_number': ticket_db_id,
                'updated_by': user_id,
                'running_title': sanitized_title
            })
        return jsonify({
            'success': True,
            'ticket_id': ticket_id,
            'running_title': sanitized_title
        })
    else:
        return jsonify({'error': 'Failed to update running title'}), 500


@ticket_bp.route('/api/toggle_ticket_status', methods=['POST'])
@login_required
def toggle_ticket_status():
    """
    Toggle or explicitly set ticket status.
    This is the ONLY endpoint that changes ticket status.
    """
    data = request.json or {}
    ticket_db_id = data.get('row_number')
    ticket_id = data.get('ticket_id')
    new_status = data.get('status')
    user_id = session.get('user_id')
    
    if not ticket_db_id:
        return jsonify({'error': 'Row number required'}), 400

    ticket = sql_logger.get_ticket_by_id(ticket_id)
    if not ticket:
        return jsonify({'error': 'Ticket not found'}), 404

    if not new_status:
        current_status = normalize_legacy_status(ticket.get('status'))
        new_status = 'Closed' if current_status == 'Open' else 'Open'

    if new_status not in ['Open', 'Review', 'Ignore', 'Closed']:
        return jsonify({'error': f'Invalid status: {new_status}'}), 400

    update_data = {
        'status': new_status,
        'last_updated': datetime.now(timezone.utc).isoformat()
    }
    
    if new_status == 'Closed':
        update_data['reopened'] = False

    success = sql_logger.update_ticket_fields(ticket_db_id, update_data)

    if success:
        display_id = sql_logger.get_display_id(ticket_id)
        is_resolved = (new_status == 'Closed')
        exp_db = get_experience_db()
        if exp_db is not None:
            exp_db.update_ticket_status(ticket_id, is_resolved, display_id=display_id)
            exp_db.update_authority_status(ticket_id, is_resolved, display_id=display_id)
        sql_logger.mark_ticket_as_authority(ticket_id, is_resolved)

        sio = get_socketio()
        if new_status == 'Closed' and ticket_id in user_locks:
            del user_locks[ticket_id]
            if sio:
                sio.emit('ticket_unlocked', {'ticket_id': ticket_id})

        if sio:
            sio.emit('ticket_status_toggled', {
                'ticket_id': ticket_id,
                'row_number': ticket_db_id,
                'new_status': new_status,
                'updated_by': user_id
            })
        return jsonify({
            'success': True,
            'message': f'Ticket status changed to {new_status}',
            'new_status': new_status
        })
    else:
        return jsonify({
            'error': 'Failed to update ticket status',
            'details': f'No ticket found with id={ticket_db_id}'
        }), 500


@ticket_bp.route('/api/send_to_customer', methods=['POST'])
@login_required
def send_to_customer():
    """Send email response to customer and record sent message in ticket history."""
    try:
        ticket_id = request.form.get('ticket_id')
        ai_response = request.form.get('ai_response')
        assigned_to = request.form.get('assigned_to')
        cc = request.form.get('cc', '')
        bcc = request.form.get('bcc', '')
        send_to = request.form.get('send_to')

        if not ticket_id or not ai_response:
            return jsonify({'error': 'Missing required fields'}), 400

        if not Config.TEST_MODE and not send_to:
            return jsonify({'error': 'Recipient email missing'}), 400

        ticket = sql_logger.get_ticket_by_id(ticket_id)
        if not ticket:
            return jsonify({'error': 'Ticket not found'}), 404

        # Parse regular uploaded attachments
        attachments = []
        try:
            attachment_count = int(request.form.get('attachment_count', 0))
        except (TypeError, ValueError):
            return jsonify({'error': 'Invalid attachment_count'}), 400

        if attachment_count < 0 or attachment_count > 50:
            return jsonify({'error': 'Attachment count out of allowed range (0-50)'}), 400

        for i in range(attachment_count):
            file = request.files.get(f'attachment_{i}')
            if file and file.filename:
                safe_name = secure_filename(file.filename) or f'attachment_{i}'
                raw_bytes = file.read()
                attachments.append({
                    'name': safe_name,
                    'content': base64.b64encode(raw_bytes).decode('utf-8'),
                    'content_type': file.content_type or 'application/octet-stream',
                    '_raw_bytes': raw_bytes
                })

        # Snapshot clean editor HTML before cid: rewriting and TEST_MODE footer injection
        # so tickets.ai_draft reloads without broken cid: images or debug banners.
        clean_draft_html = ai_response

        # Parse and extract copy-pasted inline images
        ai_response, inline_imgs = extract_inline_images(ai_response)
        attachments.extend(inline_imgs)

        # Determine actual recipients
        if Config.TEST_MODE:
            final_recipient = Config.TEST_EMAIL
            final_cc = Config.TEST_CC if Config.TEST_CC else ''
            final_bcc = ''
        else:
            final_recipient = send_to
            final_cc = cc
            final_bcc = bcc
        
        messages = sql_logger.get_thread_messages(ticket_id)
        client_groups = sql_logger.get_client_groups() or []
        internal_domain = (
            Config.USER_EMAIL.split('@')[-1].lower()
            if Config.USER_EMAIL and '@' in Config.USER_EMAIL
            else 'greenwaresolutions.com'
        )
        requested_parent_id = request.form.get('parent_message_id')
        last_message_id = resolve_reply_parent_message_id(
            ticket=ticket,
            messages=messages,
            requested_parent_id=requested_parent_id,
            client_groups=client_groups,
            internal_domain=internal_domain
        )

        if Config.TEST_MODE:
            intended_msg = f"<hr><p style='color: #666; font-size: 0.8em;'><b>[TEST MODE]</b><br>"
            intended_msg += f"<b>Intended To:</b> {html.escape(send_to or '')}<br>"
            if cc: intended_msg += f"<b>Intended CC:</b> {html.escape(cc)}<br>"
            if bcc: intended_msg += f"<b>Intended BCC:</b> {html.escape(bcc)}<br>"
            intended_msg += "</p>"
            ai_response += intended_msg

        # Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Enforce reply-only communication - start
        force_new_email = request.form.get('force_new_email', 'false').lower() == 'true'

        if not last_message_id and not force_new_email:
            logger.info(f"ℹ️ Original inbound message not found for ticket {ticket_id}. Prompting user confirmation.")
            return jsonify({
                'requires_confirmation': True,
                'reason': 'parent_not_found',
                'message': 'The original inbound email was not found in Microsoft Graph (it may have been archived, moved, or the ticket was created manually). Would you like to send this as a new email message to start a new thread?'
            }), 200

        try:
            if not last_message_id or force_new_email:
                logger.info(f"📤 Sending as new email message for ticket {ticket_id}")
                subject = ticket.get('subject') or 'Support Ticket Response'
                if Config.TEST_MODE:
                    subject = f"{Config.TEST_SUBJECT_TAG}{subject}"
                success = graph_connector.send_email(
                    user_email=Config.USER_EMAIL,
                    to_email=final_recipient,
                    subject=subject,
                    body_html=ai_response,
                    cc=final_cc,
                    bcc=final_bcc,
                    attachments=attachments
                )
            else:
                logger.info(f"📤 Replying to message {last_message_id[:10]}... for ticket {ticket_id}")
                success = graph_connector.reply_to_email(
                    user_email=Config.USER_EMAIL,
                    parent_message_id=last_message_id,
                    to_email=final_recipient,
                    body=ai_response,
                    cc=final_cc,
                    bcc=final_bcc,
                    attachments=attachments
                )
        except ParentMessageNotFoundError as e:
            logger.warning(f"Parent message missing in Graph for ticket {ticket_id}: {e}")
            if not force_new_email:
                return jsonify({
                    'requires_confirmation': True,
                    'reason': 'parent_not_found',
                    'message': 'The original inbound email thread could not be found or has been moved in Microsoft Graph. Would you like to send this as a new email message?'
                }), 200
            else:
                subject = ticket.get('subject') or 'Support Ticket Response'
                if Config.TEST_MODE:
                    subject = f"{Config.TEST_SUBJECT_TAG}{subject}"
                success = graph_connector.send_email(
                    user_email=Config.USER_EMAIL,
                    to_email=final_recipient,
                    subject=subject,
                    body_html=ai_response,
                    cc=final_cc,
                    bcc=final_bcc,
                    attachments=attachments
                )

        if not success:
            return jsonify({'error': 'Failed to send email via Microsoft Graph API'}), 500
        # Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Enforce reply-only communication - end

        actor_username = session.get('user', {}).get('username', 'system')
        update_payload = {
            'ai_draft': clean_draft_html,
            'last_updated': datetime.now(timezone.utc).isoformat(),
            'assigned_to': actor_username
        }

        sql_logger.update_ticket_fields(ticket['id'], update_payload, actor=actor_username)
        sql_logger.log_response_sent(ticket_id, actor_username, final_recipient)

        # Log sent message to thread
        sent_email_id = f"sent_{uuid.uuid4().hex}"
        soup_text = BeautifulSoup(ai_response, 'html.parser').get_text()
        
        formatted_attachments = []
        cache_root = os.path.realpath(SENT_ATTACHMENT_CACHE_FOLDER)
        for idx, att in enumerate(attachments):
            att_id = f"att_sent_{uuid.uuid4().hex[:12]}"
            att_name = att.get('name') or f'attachment_{idx}'
            is_inline = bool(att.get('is_inline') or att.get('content_id') or att.get('cid'))
            if not is_inline and att.get('_raw_bytes') is not None:
                cache_name = secure_filename(f"{att_id}_{att_name}")
                cache_path = os.path.realpath(os.path.join(cache_root, cache_name)) if cache_name else ''
                if cache_path and cache_path.startswith(cache_root + os.sep):
                    try:
                        with open(cache_path, 'wb') as cf:
                            cf.write(att['_raw_bytes'])
                    except Exception as cache_err:
                        logger.warning(f"Failed to cache sent attachment {att_name}: {cache_err}")
            formatted_attachments.append({
                'id': att_id,
                'name': att_name,
                'size': len(att.get('content', '')) * 3 // 4,
                'content_type': att.get('content_type') or att.get('contentType') or 'application/octet-stream',
                'content_id': att.get('content_id') or att.get('cid') or att.get('contentId'),
                'is_inline': is_inline
            })

        sent_msg = {
            'id': sent_email_id,
            'internet_message_id': None,
            'sender': Config.USER_EMAIL,
            'to': final_recipient,
            'body_text': soup_text,
            'body_html': ai_response,
            'received': datetime.now(timezone.utc),
            'attachments': formatted_attachments,
            'cc': final_cc,
            'bcc': final_bcc
        }
        
        sql_logger.log_message(ticket_id, sent_msg, is_internal=True)

        sio = get_socketio()
        if sio:
            sio.emit('email_sent', {'ticket_id': ticket_id})

        return jsonify({'success': True})

    except Exception as e:
        logger.error(f"Error sending email: {e}")
        return jsonify({'error': str(e)}), 500


@ticket_bp.route('/api/search', methods=['POST'])
@login_required
def search_tickets():
    """Search tickets by keyword in subjects, sender, and customer email."""
    query = (request.json or {}).get('query', '')
    if not query:
        return jsonify({'tickets': []})
    
    tickets = sql_logger.search_tickets(query)
    for ticket in tickets:
        ticket['status'] = normalize_legacy_status(ticket.get('status'))
    
    return jsonify({'tickets': tickets})


@ticket_bp.route('/api/regenerate_ai', methods=['POST'])
@login_required
def regenerate_ai():
    """DEPRECATED: Use /api/regenerate_ai_sync instead for low-latency updates."""
    return jsonify({'success': False, 'error': 'This endpoint is deprecated. Please refresh your dashboard.'}), 410


@ticket_bp.route('/api/regenerate_ai_sync', methods=['POST'])
@login_required
def regenerate_ai_sync():
    """Synchronously regenerate AI draft with optional user instructions and RAG context."""
    try:
        data = request.json or {}
        ticket_id = data.get('ticket_id')
        user_instructions = data.get('user_instructions')
        current_draft = data.get('current_draft')
        
        if not ticket_id:
            return jsonify({'success': False, 'error': 'No ticket ID provided'}), 400
            
        messages = sql_logger.get_thread_messages(ticket_id)
        if not messages:
            return jsonify({'success': False, 'error': 'No messages found for ticket'}), 404
            
        last_customer_msg = next((m for m in reversed(messages) if not m.get('is_internal')), messages[-1])
        query = last_customer_msg.get('body_text', '')
        
        docs = []
        experiences = []
        if Config.ENABLE_RAG:
            doc_db = get_documentation_db()
            if doc_db:
                docs_raw = doc_db.query_bookstack(query, n_results=Config.TOP_K_RESULTS)
                if docs_raw and 'documents' in docs_raw and docs_raw['documents']:
                    for i, doc_text in enumerate(docs_raw['documents'][0]):
                        docs.append({
                            'content': doc_text,
                            'metadata': docs_raw['metadatas'][0][i] if 'metadatas' in docs_raw else {},
                            'distance': docs_raw['distances'][0][i] if 'distances' in docs_raw else 0.5
                        })

            exp_db = get_experience_db()
            if exp_db:
                experiences = exp_db.search_similar(query, top_k=Config.TOP_K_RESULTS)
        else:
            logger.info("⏭️ Skipping RAG search in dashboard regen (ENABLE_RAG=False)")
        
        agent = get_ai_agent()
        if not agent:
            return jsonify({'success': False, 'error': 'AI agent is not configured or disabled'}), 503

        draft, provenance = agent.generate_response(
            messages=messages,
            documentation_context=docs,
            experience_context=experiences,
            user_instructions=user_instructions,
            current_draft=current_draft,
            customer_email=messages[0].get('sender'),
            subject=messages[0].get('subject')
        )
        
        if not draft:
            return jsonify({'success': False, 'error': 'AI failed to generate a response'}), 500
            
        update_payload = {
            'ai_draft': draft,
            'last_updated': datetime.now(timezone.utc).isoformat()
        }
        
        ticket = sql_logger.get_ticket_by_id(ticket_id)
        if ticket:
            actor = session.get('user', {}).get('username', 'system')
            sql_logger.update_ticket_fields(ticket['id'], update_payload, actor=actor)
            
        sio = get_socketio()
        if sio:
            sio.emit('ticket_updated', {
                'ticket_id': ticket_id,
                'updated_by': session.get('user_id')
            })
        
        return jsonify({
            'success': True, 
            'draft': draft,
            'provenance': provenance
        })
        
    except Exception as e:
        logger.error(f"Error in sync regeneration: {e}", exc_info=True)
        return jsonify({'success': False, 'error': str(e)}), 500

@ticket_bp.route('/api/tickets/<ticket_id>/merge-suggestions')
@login_required
def get_ticket_merge_suggestions(ticket_id):
    """
    Retrieve automated similarity merge suggestions for a given ticket.
    Provides suggestion metadata to empower staff with deduplication insights.
    """
    suggestions = sql_logger.get_merge_suggestions(ticket_id)
    return jsonify({'suggestions': suggestions})


@ticket_bp.route('/api/tickets/<ticket_id>/merge-suggestions/<target_id>/dismiss', methods=['POST'])
@login_required
def dismiss_ticket_merge_suggestion(ticket_id, target_id):
    """
    Dismiss a specific merge suggestion between source and target tickets.
    Clears the suggestion so it does not distract the support staff.
    """
    success = sql_logger.dismiss_merge_suggestion(ticket_id, target_id)
    return jsonify({'success': success})


@ticket_bp.route('/api/tickets/search-for-merge')
@login_required
def search_tickets_for_merge_api():
    """
    Search non-deleted tickets across subjects, customer emails, and IDs.
    Powers the manual search bar in the ticket merge modal.
    """
    query = request.args.get('q', '').strip()
    exclude_id = request.args.get('exclude', '').strip()
    if not query:
        return jsonify({'tickets': []})

    tickets = sql_logger.search_tickets_for_merge(query, exclude_ticket_id=exclude_id, limit=20)
    return jsonify({'tickets': tickets})


@ticket_bp.route('/api/tickets/<source_id>/merge', methods=['POST'])
@login_required
def merge_ticket_api(source_id):
    """
    Consolidate source_id into a chosen target ticket.
    Atomically migrates message history and attachments, soft-deletes the source,
    and broadcasts a socket event to keep all staff clients in sync.
    """
    data = request.get_json() or {}
    target_id = data.get('target_ticket_id')
    if not target_id:
        return jsonify({'error': 'Target ticket ID is required'}), 400

    if source_id == target_id:
        return jsonify({'error': 'Cannot merge a ticket into itself'}), 400

    current_user = get_current_user() or {}
    actor = current_user.get('username') or session.get('user', {}).get('username', 'system')

    success = sql_logger.execute_merge(source_id, target_id, actor=actor)
    if not success:
        return jsonify({'error': 'Failed to merge tickets in database'}), 500

    sio = get_socketio()
    if sio:
        sio.emit('ticket_updated', {
            'ticket_id': target_id,
            'updated_by': session.get('user_id'),
            'action': 'merged'
        })
        sio.emit('ticket_deleted', {
            'ticket_id': source_id
        })

    return jsonify({
        'success': True,
        'message': f'Ticket successfully merged into {target_id}'
    })

__all__ = ['ticket_bp']
# Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Ticket Management Blueprint - end
