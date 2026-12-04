let currentTickets = [];
let currentFilter = typeof userRole !== 'undefined' && userRole === 'admin' ? 'Open' : 'all';
let currentVisibility = typeof userRole !== 'undefined' && userRole === 'admin' ? 'all' : 'mine';
let currentTimeRange = 'all';
let customFromDate = null;
let customToDate = null;
let currentTicketRow = null;
let currentTicketIdStr = null;
let replyEditor = null;
let cachedDevOpsMeta = null;
let pendingReplyDraftHtml = null;
let pendingReplyEditable = true;
let pendingDevOpsDescHtml = null;
let pendingDevOpsReproHtml = null;
let activeEditorWrapper = null;
let currentAssignmentFilter = null;
let currentCoworkerFilter = null;
let currentCustomerFilter = null;
let currentSortMode = 'default';
let isTicketLocked = false;
let isRightPanelCollapsed = false;
let isComposerFullscreen = false;
let selectedReplyMessageId = null;
let defaultReplyMessageId = null;
let currentTicketStatus = null; // Added this as it was used but not declared globally in the snippet (or was it?)
let currentPage = 1;
const pageSize = 50;
let lastDisplayState = "";
let globalConfig = {};
async function fetchConfig() {
    try {
        const response = await fetch('/api/config');
        globalConfig = await response.json();
    } catch (err) {
        console.error("Error fetching config:", err);
    }
}
fetchConfig();

let allContacts = [];
async function fetchContacts() {
    try {
        const response = await fetch('/api/contacts');
        const data = await response.json();
        allContacts = data.contacts || [];
    } catch (err) {
        console.error("Error fetching contacts:", err);
    }
}

let clientGroupsList = [];
let clientDomainToGroupMap = new Map();

async function loadClientGroups() {
    try {
        const response = await fetch('/api/client_groups');
        if (!response.ok) return;
        const data = await response.json();
        const rawGroups = data.groups || [];
        clientGroupsList = rawGroups;

        clientDomainToGroupMap.clear();
        rawGroups.forEach(g => {
            if (g.type === 'group' && g.domains) {
                const domains = g.domains.split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
                domains.forEach(d => {
                    clientDomainToGroupMap.set(d, g);
                });
            }
        });
    } catch (err) {
        console.error("Error fetching client groups:", err);
    }
}
loadClientGroups();

/**
 * Extract distinct valid lowercase email addresses from raw text strings.
 *
 * @param {string} rawString - Delimited email string
 * @returns {Array<string>} Normalized email addresses
 */
function extractEmailAddresses(rawString) {
    if (!rawString || typeof rawString !== 'string') return [];
    const emailRegex = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+/g;
    const matches = rawString.match(emailRegex) || [];
    return [...new Set(matches.map(e => e.trim().toLowerCase()))];
}

/**
 * Resolves permitted domains for autocomplete suggestions:
 * Customer Entity Group Domains + 'greenwaresolutions.com'.
 *
 * @returns {{groupName: string, allowedDomains: Set<string>, customerOnlyDomains: Set<string>}}
 */
function getCustomerGroupAndStaffDomains() {
    const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
    const rawCustomerEmail = (activeTicket && activeTicket.customer_email) || 
                             (document.getElementById('modal-email') ? document.getElementById('modal-email').textContent.trim() : '');
    
    const customerDomain = rawCustomerEmail.includes('@') ? rawCustomerEmail.split('@').pop().toLowerCase().trim() : '';
    const group = customerDomain ? clientDomainToGroupMap.get(customerDomain) : null;

    const allowed = new Set();
    const customerOnly = new Set();

    if (group && group.domains) {
        group.domains.split(',').forEach(d => {
            const clean = d.trim().toLowerCase();
            if (clean) {
                allowed.add(clean);
                customerOnly.add(clean);
            }
        });
    } else if (customerDomain) {
        allowed.add(customerDomain);
        customerOnly.add(customerDomain);
    }
    
    // Always include internal organization domain for autocomplete suggestions
    allowed.add('greenwaresolutions.com');

    return {
        groupName: (group && group.name) || customerDomain || 'Customer',
        allowedDomains: allowed,
        customerOnlyDomains: customerOnly
    };
}

/**
 * Modern Email Tag Component managing chips, autocomplete, and hidden value syncing.
 */
class EmailTagInput {
    constructor(containerId, inputId, hiddenId, suggestionsId) {
        this.container = document.getElementById(containerId);
        this.inlineInput = document.getElementById(inputId);
        this.hiddenInput = document.getElementById(hiddenId);
        this.suggestions = document.getElementById(suggestionsId);
        this.emails = [];
        this.activeIndex = -1;

        if (this.container && this.inlineInput && this.hiddenInput) {
            this.initEvents();
        }
    }

    initEvents() {
        this.inlineInput.addEventListener('keydown', (e) => this.handleKeydown(e));
        this.inlineInput.addEventListener('input', () => this.handleInput());
        this.inlineInput.addEventListener('paste', (e) => this.handlePaste(e));

        if (this.suggestions) {
            this.suggestions.addEventListener('click', (e) => {
                const item = e.target.closest('.autocomplete-suggestion');
                if (item && item.dataset.email) {
                    this.addEmail(item.dataset.email);
                    this.inlineInput.value = '';
                    this.suggestions.style.display = 'none';
                    this.inlineInput.focus();
                }
            });
        }

        document.addEventListener('click', (e) => {
            if (!this.container.contains(e.target) && (!this.suggestions || !this.suggestions.contains(e.target))) {
                if (this.suggestions) this.suggestions.style.display = 'none';
            }
        });
    }

    handleKeydown(e) {
        const value = this.inlineInput.value.trim();

        // Autocomplete keyboard navigation
        if (this.suggestions && this.suggestions.style.display === 'block') {
            const items = this.suggestions.querySelectorAll('.autocomplete-suggestion');
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                this.activeIndex = (this.activeIndex + 1) % items.length;
                this.updateActiveItem(items);
                return;
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                this.activeIndex = (this.activeIndex - 1 + items.length) % items.length;
                this.updateActiveItem(items);
                return;
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (this.activeIndex > -1 && items[this.activeIndex]) {
                    this.addEmail(items[this.activeIndex].dataset.email);
                    this.inlineInput.value = '';
                    this.suggestions.style.display = 'none';
                    return;
                }
            } else if (e.key === 'Escape') {
                this.suggestions.style.display = 'none';
                return;
            }
        }

        // Convert to bubble on Enter, Comma, or Tab (if value present)
        if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && value)) {
            if (value) {
                e.preventDefault();
                this.addEmail(value);
                this.inlineInput.value = '';
                if (this.suggestions) this.suggestions.style.display = 'none';
            }
        } else if (e.key === 'Backspace' && this.inlineInput.value === '' && this.emails.length > 0) {
            this.removeEmail(this.emails.length - 1);
        }
    }

    handleInput() {
        const query = this.inlineInput.value.trim().toLowerCase();
        if (query.length < 1 || !this.suggestions) {
            if (this.suggestions) this.suggestions.style.display = 'none';
            return;
        }

        // Filter allContacts by customer entity group domains + greenwaresolutions.com
        const domainInfo = getCustomerGroupAndStaffDomains();
        const allowedDomains = domainInfo.allowedDomains;

        const filtered = allContacts.filter(contact => {
            const email = contact.toLowerCase();
            if (this.emails.includes(email)) return false;

            const domain = email.includes('@') ? email.split('@').pop().trim() : '';
            const matchesDomain = allowedDomains.has(domain) || [...allowedDomains].some(d => domain.endsWith('.' + d));
            return matchesDomain && email.includes(query);
        }).slice(0, 10);

        if (filtered.length > 0) {
            this.suggestions.innerHTML = filtered.map((c, i) => `
                <div class="autocomplete-suggestion d-flex justify-content-between align-items-center" data-index="${i}" data-email="${escapeHtml(c)}">
                    <span>${escapeHtml(c)}</span>
                    <span class="badge ${c.endsWith('@greenwaresolutions.com') ? 'bg-secondary' : 'bg-success'}" style="font-size: 0.68rem;">
                        ${c.endsWith('@greenwaresolutions.com') ? 'Internal' : 'Customer'}
                    </span>
                </div>
            `).join('');
            this.suggestions.style.display = 'block';
            this.activeIndex = -1;
        } else {
            this.suggestions.style.display = 'none';
        }
    }

    handlePaste(e) {
        e.preventDefault();
        const pasteData = (e.clipboardData || window.clipboardData).getData('text');
        if (!pasteData) return;

        const tokens = extractEmailAddresses(pasteData);
        if (tokens.length > 0) {
            tokens.forEach(tok => this.addEmail(tok));
        } else {
            const rawTokens = pasteData.split(/[,\s;]+/).filter(Boolean);
            rawTokens.forEach(tok => this.addEmail(tok));
        }
        this.inlineInput.value = '';
    }

    addEmail(emailStr) {
        const clean = emailStr.replace(/[<>,;]/g, '').trim().toLowerCase();
        if (!clean || !clean.includes('@') || this.emails.includes(clean)) return;

        this.emails.push(clean);
        this.render();
    }

    removeEmail(index) {
        this.emails.splice(index, 1);
        this.render();
    }

    setValues(emailArray) {
        this.emails = (emailArray || [])
            .map(e => (typeof e === 'string' ? e.replace(/[<>,;]/g, '').trim().toLowerCase() : ''))
            .filter(e => e && e.includes('@'));
        this.render();
    }

    commitPendingInput() {
        const val = this.inlineInput.value.trim();
        if (val) {
            this.addEmail(val);
            this.inlineInput.value = '';
            if (this.suggestions) this.suggestions.style.display = 'none';
        }
    }

    render() {
        if (this.hiddenInput) {
            this.hiddenInput.value = this.emails.join(', ');
        }

        const domainInfo = getCustomerGroupAndStaffDomains();
        const chipsHtml = this.emails.map((email, idx) => {
            const domain = email.split('@').pop();
            const isExternal = !domainInfo.customerOnlyDomains.has(domain) && domain !== 'greenwaresolutions.com';

            return `
                <span class="email-bubble ${isExternal ? 'external-domain' : ''}" data-index="${idx}">
                    <span class="bubble-text" title="${escapeHtml(email)}">${escapeHtml(email)}</span>
                    <button type="button" class="bubble-remove" onclick="removeEmailTag('${this.hiddenInput.id}', ${idx})" tabindex="-1">&times;</button>
                </span>
            `;
        }).join('');

        const existingBubbles = this.container.querySelectorAll('.email-bubble');
        existingBubbles.forEach(b => b.remove());
        this.inlineInput.insertAdjacentHTML('beforebegin', chipsHtml);
    }

    updateActiveItem(items) {
        items.forEach((item, i) => {
            item.classList.toggle('active', i === this.activeIndex);
        });
    }
}

let tagInputs = {};

function initEmailTagInputs() {
    tagInputs['emailTo'] = new EmailTagInput('emailToContainer', 'emailToInput', 'emailTo', 'suggestionsTo');
    tagInputs['emailCC'] = new EmailTagInput('emailCcContainer', 'emailCcInput', 'emailCC', 'suggestionsCC');
    tagInputs['emailBCC'] = new EmailTagInput('emailBccContainer', 'emailBccInput', 'emailBCC', 'suggestionsBCC');
}

function removeEmailTag(inputId, index) {
    if (tagInputs[inputId]) {
        tagInputs[inputId].removeEmail(index);
    }
}

function focusBubbleInput(inputId) {
    const map = { emailTo: 'emailToInput', emailCC: 'emailCcInput', emailBCC: 'emailBccInput' };
    const el = document.getElementById(map[inputId]);
    if (el) el.focus();
}

/**
 * Audit all recipients in To, CC, and BCC against authorized customer group domains.
 *
 * @returns {{isSafe: boolean, groupName: string, allowedCount: number, mismatched: Array<{field: string, email: string, domain: string}>}}
 */
function auditRecipientDomainsSafety() {
    const domainInfo = getCustomerGroupAndStaffDomains();
    const customerGroupDomains = domainInfo.customerOnlyDomains;

    const fields = [
        { name: 'To', inputId: 'emailTo' },
        { name: 'CC', inputId: 'emailCC' },
        { name: 'BCC', inputId: 'emailBCC' }
    ];

    const mismatched = [];

    fields.forEach(f => {
        const inputInstance = tagInputs[f.inputId];
        const emails = inputInstance ? inputInstance.emails : extractEmailAddresses(document.getElementById(f.inputId)?.value || '');
        
        emails.forEach(email => {
            const domain = email.split('@').pop().toLowerCase().trim();
            const isMatch = customerGroupDomains.has(domain) || [...customerGroupDomains].some(d => domain.endsWith('.' + d));
            if (!isMatch) {
                mismatched.push({ field: f.name, email, domain });
            }
        });
    });

    return {
        isSafe: mismatched.length === 0,
        groupName: domainInfo.groupName,
        allowedCount: customerGroupDomains.size,
        mismatched
    };
}

function showDomainSafetyModal(audit) {
    const modal = document.getElementById('domainSafetyModal');
    if (!modal) return;

    const groupNameEl = document.getElementById('domainSafetyGroupName');
    if (groupNameEl) groupNameEl.textContent = audit.groupName;

    const badgeEl = document.getElementById('domainSafetyAllowedDomainsBadge');
    if (badgeEl) badgeEl.textContent = `${audit.allowedCount} domain${audit.allowedCount !== 1 ? 's' : ''}`;

    const listEl = document.getElementById('domainSafetyRecipientList');
    if (listEl) {
        listEl.innerHTML = audit.mismatched.map(m => `
            <div class="d-flex align-items-center justify-content-between p-1 px-2 rounded" style="background: var(--bg-card); border: 1px solid var(--border-color); font-size: 0.82rem;">
                <div class="d-flex align-items-center gap-2 text-truncate me-2">
                    <span class="badge ${m.field === 'To' ? 'bg-primary' : m.field === 'CC' ? 'bg-info text-dark' : 'bg-warning text-dark'}" style="font-size: 0.7rem; min-width: 32px;">${m.field}</span>
                    <span class="text-truncate text-primary" style="font-weight: 500;">${escapeHtml(m.email)}</span>
                </div>
                <span class="badge bg-danger-subtle text-danger" style="font-size: 0.72rem; border: 1px solid rgba(239, 68, 68, 0.2);">${escapeHtml(m.domain)}</span>
            </div>
        `).join('');
    }

    modal.classList.add('active');
    modal.style.display = 'flex';
}

function closeDomainSafetyModal() {
    const modal = document.getElementById('domainSafetyModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
}

function confirmSendWithExternalDomains() {
    closeDomainSafetyModal();
    sendToCustomer(true);
}

const socket = io({ transports: ['websocket', 'polling'] });

function formatDate(isoString) {
    if (!isoString) return '';
    try {
        const date = new Date(isoString);
        return date.toLocaleString('en-GB', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        });
    } catch (e) {
        return isoString;
    }
}

function getLocalDateString(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return '';
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function truncateTicketId(id) {
    if (!id) return 'NO-ID';
    if (id.length < 20) return id;
    return id.substring(0, 10) + '...' + id.substring(id.length - 6);
}

// Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Theme managed centrally via shared/theme.js - start
// Note: toggleTheme and updateThemeButton are loaded globally from static/shared/theme.js
// Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Theme managed centrally via shared/theme.js - end

/*
function initializeEditor() {
    if (!quillEditor) {
        quillEditor = new Quill('#editor', {
            theme: 'snow',
            modules: {
                toolbar: [
                    [{ 'header': [1, 2, 3, false] }],
                    ['bold', 'italic', 'underline', 'strike'],
                    [{ 'color': [] }, { 'background': [] }],
                    [{ 'list': 'ordered' }, { 'list': 'bullet' }],
                    [{ 'align': [] }],
                    ['link', 'image'],
                    ['clean']
                ]
            },
            placeholder: 'Compose your email response here...'
        });
    }
}
*/
function initializeEditor() {
    // Quill initialization is disabled
}

function toggleField(fieldId) {
    const field = document.getElementById(fieldId);
    field.classList.toggle('hidden');
}

function formatFileSize(bytes) {
    if (!bytes || bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

function cleanMessageBody(text) {
    if (!text) return '';
    if (text.includes('<') && text.includes('>')) {
        return text;
    }
    let div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function toggleRightPanel() {
    const panel = document.getElementById('rightPanel');
    if (!panel) return;
    if (isComposerFullscreen && !isRightPanelCollapsed) {
        toggleComposerFullscreen(false);
    }
    isRightPanelCollapsed = !isRightPanelCollapsed;

    if (isRightPanelCollapsed) {
        panel.classList.add('collapsed');
    } else {
        panel.classList.remove('collapsed');
    }
}

/**
 * Toggle fullscreen reply composer by sliding the left ticket/thread panel collapsed.
 *
 * @param {boolean|null} forceState - Optional explicit state; toggles when null
 */
function toggleComposerFullscreen(forceState = null) {
    const leftPanel = document.getElementById('leftPanel');
    const rightPanel = document.getElementById('rightPanel');
    const layout = document.getElementById('ticketModalLayout');
    const btn = document.getElementById('btnComposerFullscreen');
    if (!leftPanel || !layout) return;

    isComposerFullscreen = forceState !== null ? Boolean(forceState) : !isComposerFullscreen;

    if (isComposerFullscreen) {
        if (rightPanel && isRightPanelCollapsed) {
            isRightPanelCollapsed = false;
            rightPanel.classList.remove('collapsed');
        }
        leftPanel.classList.add('collapsed');
        layout.classList.add('composer-fullscreen');
        if (btn) {
            btn.title = 'Exit Fullscreen Reply Composer';
            btn.innerHTML = '<i class="fa fa-compress"></i>';
        }
    } else {
        leftPanel.classList.remove('collapsed');
        layout.classList.remove('composer-fullscreen');
        if (btn) {
            btn.title = 'Fullscreen Reply Composer';
            btn.innerHTML = '<i class="fa fa-expand"></i>';
        }
    }
}

function updateAttachedFilesList() {
    // Legacy attachment container retired; outbound files are managed via emailPendingAttachments.
}

function removeAttachment() {
    // Legacy attachment handler retired.
}

async function loadTickets() {
    try {
        if (!clientGroupsList || clientGroupsList.length === 0) {
            await loadClientGroups();
        }
        const response = await fetch('/api/tickets');
        const data = await response.json();

        currentTickets = data.tickets.map(t => ({
            ...t,
            row_number: t.id
        }));

        // Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Update Last Refreshed Timestamp on Load - start
        lastRefreshedTimestamp = Date.now();
        updateRefreshTooltip();
        // Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Update Last Refreshed Timestamp on Load - end

        displayTickets();
    } catch (error) {
        console.error('Error loading tickets:', error);
    }
}

let filterComboboxBlurTimeout = {};

function closeAllFilterComboboxes() {
    ['filterAssignedDropdown', 'filterCoworkerDropdown', 'filterCustomerDropdown'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
}

function showFilterCombobox(type) {
    const inputId = type === 'assigned' ? 'filter-assigned-input' : (type === 'coworker' ? 'filter-coworker-input' : 'filter-customer-input');
    const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
    const input = document.getElementById(inputId);
    const dropdown = document.getElementById(dropdownId);
    if (!input || !dropdown) return;

    if (filterComboboxBlurTimeout[type]) {
        clearTimeout(filterComboboxBlurTimeout[type]);
        filterComboboxBlurTimeout[type] = null;
    }

    // Close sort dropdown if open
    const sortDropdown = document.getElementById('sortFilterContent');
    const sortBtn = document.getElementById('sortFilterBtn');
    if (sortDropdown) sortDropdown.classList.remove('show');
    if (sortBtn) sortBtn.classList.remove('open');

    // Close other filter dropdowns
    ['assigned', 'coworker', 'customer'].forEach(other => {
        if (other !== type) {
            const otherDropdownId = other === 'assigned' ? 'filterAssignedDropdown' : (other === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
            const otherEl = document.getElementById(otherDropdownId);
            if (otherEl) otherEl.style.display = 'none';
        }
    });

    input.select();
    renderFilterComboboxDropdown(type, '');
}

function handleFilterComboboxBlur(type) {
    if (filterComboboxBlurTimeout[type]) {
        clearTimeout(filterComboboxBlurTimeout[type]);
    }
    filterComboboxBlurTimeout[type] = setTimeout(() => {
        const inputId = type === 'assigned' ? 'filter-assigned-input' : (type === 'coworker' ? 'filter-coworker-input' : 'filter-customer-input');
        const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
        const input = document.getElementById(inputId);
        const dropdown = document.getElementById(dropdownId);
        if (!input) return;

        let activeVal = '';
        if (type === 'assigned') activeVal = currentAssignmentFilter || '';
        else if (type === 'coworker') activeVal = currentCoworkerFilter || '';
        else if (type === 'customer') activeVal = currentCustomerFilter || '';

        input.value = activeVal;
        if (dropdown) dropdown.style.display = 'none';
        filterComboboxBlurTimeout[type] = null;
    }, 250);
}

function filterFilterCombobox(type) {
    const inputId = type === 'assigned' ? 'filter-assigned-input' : (type === 'coworker' ? 'filter-coworker-input' : 'filter-customer-input');
    const input = document.getElementById(inputId);
    if (!input) return;
    renderFilterComboboxDropdown(type, input.value.trim());
}

function getFilterUsersList() {
    if (assignableUsersList && assignableUsersList.length > 0) {
        return assignableUsersList;
    }
    const legacy = document.getElementById('modal-assignment');
    if (legacy && legacy.options && legacy.options.length > 0) {
        assignableUsersList = Array.from(legacy.options)
            .filter(opt => opt.value && opt.value !== 'Unassigned')
            .map(opt => ({ id: opt.value, username: opt.value, role: 'staff' }));
        return assignableUsersList;
    }
    const userMap = new Map();
    currentTickets.forEach(t => {
        if (t.assigned_to && t.assigned_to !== 'Unassigned') {
            userMap.set(t.assigned_to, { id: t.assigned_to, username: t.assigned_to, role: 'staff' });
        }
        if (t.co_worker && t.co_worker.trim()) {
            userMap.set(t.co_worker, { id: t.co_worker, username: t.co_worker, role: 'staff' });
        }
    });
    return Array.from(userMap.values());
}

/**
 * Calculates the number of active/open tickets assigned to or collaborated by a user.
 * @param {string} username - Target staff username
 * @param {string} roleField - 'assigned_to' / 'assigned' or 'co_worker' / 'coworker'
 * @returns {number} Active/open ticket count
 */
function getActiveTicketCount(username, roleField) {
    if (!username || !currentTickets || currentTickets.length === 0) return 0;
    const target = username.toLowerCase();
    const isCoworker = (roleField === 'co_worker' || roleField === 'coworker');
    return currentTickets.filter(t => {
        const assigned = isCoworker ? t.co_worker : t.assigned_to;
        if (!assigned || assigned.toLowerCase() !== target) return false;
        const status = normalizeStatus(t.status);
        return status === 'Open' || status === 'Review';
    }).length;
}

/**
 * Resolves a customer filter value (group name or domain) to a Set of matching lowercase domains.
 * @param {string} filterValue - Group name (e.g. '360One') or domain (e.g. 'centrum.co.in')
 * @returns {Set<string>|null} Set of lowercase domain strings
 */
function getDomainsForCustomerFilter(filterValue) {
    if (!filterValue) return null;
    const lower = filterValue.trim().toLowerCase();

    if (clientGroupsList && clientGroupsList.length > 0) {
        const matchedGroup = clientGroupsList.find(g => g.type === 'group' && g.name && g.name.toLowerCase() === lower);
        if (matchedGroup && matchedGroup.domains) {
            const doms = matchedGroup.domains.split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
            return new Set(doms);
        }
    }

    return new Set([lower]);
}

/**
 * Calculates the number of active/open tickets associated with a customer entity (group or domain).
 * @param {Object|string} entity - Group object or domain string
 * @returns {number} Active/open ticket count
 */
function getCustomerActiveTicketCount(entity) {
    if (!entity || !currentTickets || currentTickets.length === 0) return 0;

    let targetDomains = null;
    if (typeof entity === 'object' && entity !== null) {
        if (entity.type === 'group' && entity.domains) {
            const doms = entity.domains.split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
            targetDomains = new Set(doms);
        } else {
            const dom = (entity.domains || entity.name || '').trim().toLowerCase();
            targetDomains = new Set([dom]);
        }
    } else if (typeof entity === 'string') {
        targetDomains = getDomainsForCustomerFilter(entity);
    }

    if (!targetDomains || targetDomains.size === 0) return 0;

    return currentTickets.filter(t => {
        if (!t.customer_email || !t.customer_email.includes('@')) return false;
        const emailParts = t.customer_email.trim().split('@');
        if (emailParts.length < 2) return false;
        const ticketDomain = emailParts.pop().toLowerCase();
        if (!targetDomains.has(ticketDomain)) return false;
        const status = normalizeStatus(t.status);
        return status === 'Open' || status === 'Review';
    }).length;
}

function renderFilterComboboxDropdown(type, query) {
    const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
    const dropdown = document.getElementById(dropdownId);
    if (!dropdown) return;

    const lowerQuery = (query || '').toLowerCase();
    let html = '';

    if (type === 'assigned') {
        const users = getFilterUsersList();
        const matches = users.filter(u => u.username && u.username.toLowerCase().includes(lowerQuery));

        matches.sort((a, b) => {
            const countA = getActiveTicketCount(a.username, 'assigned');
            const countB = getActiveTicketCount(b.username, 'assigned');
            if (countB !== countA) return countB - countA;
            return a.username.localeCompare(b.username);
        });

        const unassignedCount = currentTickets ? currentTickets.filter(t => {
            const isUnassigned = !t.assigned_to || t.assigned_to === 'Unassigned' || !t.assigned_to.trim();
            if (!isUnassigned) return false;
            const status = normalizeStatus(t.status);
            return status === 'Open' || status === 'Review';
        }).length : 0;
        const unassignedBadge = unassignedCount > 0
            ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${unassignedCount} active ticket${unassignedCount === 1 ? '' : 's'}">${unassignedCount} active</span>`
            : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;

        html += `
            <div class="combobox-item ${currentAssignmentFilter === null ? 'active' : ''}" onmousedown="event.preventDefault(); selectFilterCombobox('assigned', null);" onclick="selectFilterCombobox('assigned', null);">
                <span><i class="fa fa-users me-2 text-muted"></i> <em>All Assignments</em></span>
            </div>
            <div class="combobox-item ${currentAssignmentFilter === 'Unassigned' ? 'active' : ''}" onmousedown="event.preventDefault(); selectFilterCombobox('assigned', 'Unassigned');" onclick="selectFilterCombobox('assigned', 'Unassigned');">
                <span><i class="fa fa-user-slash me-2 text-muted"></i> <em>Unassigned</em></span>
                ${unassignedBadge}
            </div>
        `;

        if (matches.length > 0) {
            matches.forEach(u => {
                const isSelected = currentAssignmentFilter === u.username ? 'active' : '';
                const count = getActiveTicketCount(u.username, 'assigned');
                const ticketBadge = count > 0
                    ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${count} active ticket${count === 1 ? '' : 's'}">${count} active</span>`
                    : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;
                html += `
                    <div class="combobox-item ${isSelected}" onmousedown="event.preventDefault(); selectFilterCombobox('assigned', '${escapeHtml(u.username)}');" onclick="selectFilterCombobox('assigned', '${escapeHtml(u.username)}');">
                        <span><i class="fa fa-user me-2" style="color: var(--accent);"></i> <strong>${escapeHtml(u.username)}</strong></span>
                        ${ticketBadge}
                    </div>
                `;
            });

            const exactMatch = matches.some(u => u.username.toLowerCase() === lowerQuery);
            if (query && query.trim().length > 0 && !exactMatch) {
                html += `
                    <div class="combobox-item" style="border-top: 1px dashed var(--border-color); background: rgba(59, 130, 246, 0.06);" onmousedown="event.preventDefault(); triggerFilterQuickAdd('assigned');" onclick="triggerFilterQuickAdd('assigned');">
                        <span style="color: var(--primary); font-weight: 600;"><i class="fa fa-user-plus me-2"></i> Add Employee "${escapeHtml(query)}"</span>
                    </div>
                `;
            }
        } else if (lowerQuery) {
            html += `
                <div class="combobox-zero-state p-3 text-center">
                    <div class="zero-msg small text-muted mb-2"><i class="fa fa-magnifying-glass me-1"></i> No assignee found matching "<strong>${escapeHtml(query)}</strong>"</div>
                    <button type="button" class="btn btn-primary btn-sm w-100 d-inline-flex align-items-center justify-content-center gap-2" style="font-weight: 600; padding: 7px 12px; border-radius: 6px; cursor: pointer;" onmousedown="event.preventDefault(); triggerFilterQuickAdd('assigned');" onclick="triggerFilterQuickAdd('assigned');">
                        <i class="fa fa-user-plus"></i> Add Employee
                    </button>
                </div>
            `;
        }
    } else if (type === 'coworker') {
        const users = getFilterUsersList();
        const matches = users.filter(u => u.username && u.username.toLowerCase().includes(lowerQuery));

        matches.sort((a, b) => {
            const countA = getActiveTicketCount(a.username, 'co_worker');
            const countB = getActiveTicketCount(b.username, 'co_worker');
            if (countB !== countA) return countB - countA;
            return a.username.localeCompare(b.username);
        });

        const noCoworkerCount = currentTickets ? currentTickets.filter(t => {
            const hasNoCoworker = !t.co_worker || !t.co_worker.trim();
            if (!hasNoCoworker) return false;
            const status = normalizeStatus(t.status);
            return status === 'Open' || status === 'Review';
        }).length : 0;
        const noCoworkerBadge = noCoworkerCount > 0
            ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${noCoworkerCount} active ticket${noCoworkerCount === 1 ? '' : 's'}">${noCoworkerCount} active</span>`
            : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;

        html += `
            <div class="combobox-item ${currentCoworkerFilter === null ? 'active' : ''}" onmousedown="event.preventDefault(); selectFilterCombobox('coworker', null);" onclick="selectFilterCombobox('coworker', null);">
                <span><i class="fa fa-users me-2 text-muted"></i> <em>All Co-Workers</em></span>
            </div>
            <div class="combobox-item ${currentCoworkerFilter === 'None' ? 'active' : ''}" onmousedown="event.preventDefault(); selectFilterCombobox('coworker', 'None');" onclick="selectFilterCombobox('coworker', 'None');">
                <span><i class="fa fa-ban me-2 text-muted"></i> <em>None (No Co-Worker)</em></span>
                ${noCoworkerBadge}
            </div>
        `;

        if (matches.length > 0) {
            matches.forEach(u => {
                const isSelected = currentCoworkerFilter === u.username ? 'active' : '';
                const count = getActiveTicketCount(u.username, 'co_worker');
                const ticketBadge = count > 0
                    ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${count} active ticket${count === 1 ? '' : 's'}">${count} active</span>`
                    : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;
                html += `
                    <div class="combobox-item ${isSelected}" onmousedown="event.preventDefault(); selectFilterCombobox('coworker', '${escapeHtml(u.username)}');" onclick="selectFilterCombobox('coworker', '${escapeHtml(u.username)}');">
                        <span><i class="fa fa-user-friends me-2" style="color: var(--accent);"></i> <strong>${escapeHtml(u.username)}</strong></span>
                        ${ticketBadge}
                    </div>
                `;
            });

            const exactMatch = matches.some(u => u.username.toLowerCase() === lowerQuery);
            if (query && query.trim().length > 0 && !exactMatch) {
                html += `
                    <div class="combobox-item" style="border-top: 1px dashed var(--border-color); background: rgba(59, 130, 246, 0.06);" onmousedown="event.preventDefault(); triggerFilterQuickAdd('coworker');" onclick="triggerFilterQuickAdd('coworker');">
                        <span style="color: var(--primary); font-weight: 600;"><i class="fa fa-user-plus me-2"></i> Add Employee "${escapeHtml(query)}"</span>
                    </div>
                `;
            }
        } else if (lowerQuery) {
            html += `
                <div class="combobox-zero-state p-3 text-center">
                    <div class="zero-msg small text-muted mb-2"><i class="fa fa-magnifying-glass me-1"></i> No co-worker found matching "<strong>${escapeHtml(query)}</strong>"</div>
                    <button type="button" class="btn btn-primary btn-sm w-100 d-inline-flex align-items-center justify-content-center gap-2" style="font-weight: 600; padding: 7px 12px; border-radius: 6px; cursor: pointer;" onmousedown="event.preventDefault(); triggerFilterQuickAdd('coworker');" onclick="triggerFilterQuickAdd('coworker');">
                        <i class="fa fa-user-plus"></i> Add Employee
                    </button>
                </div>
            `;
        }
    } else if (type === 'customer') {
        const ticketDomains = new Set();
        currentTickets.forEach(ticket => {
            if (ticket.customer_email && ticket.customer_email.includes('@')) {
                const domain = ticket.customer_email.trim().split('@').pop().toLowerCase();
                if (domain) ticketDomains.add(domain);
            }
        });

        const registeredGroups = (clientGroupsList || [])
            .filter(g => g.type === 'group')
            .map(g => ({
                id: g.id,
                name: g.name,
                domains: g.domains || '',
                type: 'group'
            }));

        const standaloneDomains = [];
        ticketDomains.forEach(domain => {
            if (!clientDomainToGroupMap.has(domain)) {
                standaloneDomains.push({
                    id: null,
                    name: domain,
                    domains: domain,
                    type: 'domain'
                });
            }
        });

        const allEntities = [...registeredGroups, ...standaloneDomains];

        const matches = allEntities.filter(entity => {
            if (!lowerQuery) return true;
            if (entity.name && entity.name.toLowerCase().includes(lowerQuery)) return true;
            if (entity.domains && entity.domains.toLowerCase().includes(lowerQuery)) return true;
            return false;
        });

        matches.sort((a, b) => {
            const countA = getCustomerActiveTicketCount(a);
            const countB = getCustomerActiveTicketCount(b);
            if (countB !== countA) return countB - countA;
            return a.name.localeCompare(b.name);
        });

        html += `
            <div class="combobox-item ${currentCustomerFilter === null ? 'active' : ''}" onmousedown="event.preventDefault(); selectFilterCombobox('customer', null);" onclick="selectFilterCombobox('customer', null);">
                <span><i class="fa fa-globe me-2 text-muted"></i> <em>All Customers</em></span>
            </div>
        `;

        if (matches.length > 0) {
            matches.forEach(entity => {
                const isSelected = (currentCustomerFilter && currentCustomerFilter.toLowerCase() === entity.name.toLowerCase()) ? 'active' : '';
                const count = getCustomerActiveTicketCount(entity);
                const ticketBadge = count > 0
                    ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${count} active ticket${count === 1 ? '' : 's'}">${count} active</span>`
                    : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;

                if (entity.type === 'group') {
                    html += `
                        <div class="combobox-item ${isSelected}" style="padding: 7px 12px;" onmousedown="event.preventDefault(); selectFilterCombobox('customer', '${escapeHtml(entity.name)}');" onclick="selectFilterCombobox('customer', '${escapeHtml(entity.name)}');">
                            <div class="d-flex flex-column" style="min-width: 0; max-width: 78%;">
                                <span class="d-flex align-items-center gap-1">
                                    <i class="fa fa-building me-1" style="color: var(--accent); font-size: 0.85rem;"></i>
                                    <strong>${escapeHtml(entity.name)}</strong>
                                    <span class="badge" style="font-size:0.58rem; padding: 1px 5px; background: rgba(59, 130, 246, 0.18); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.35); border-radius: 4px;">Group</span>
                                </span>
                                <small class="text-muted text-truncate" style="font-size: 0.72rem; padding-left: 17px;" title="${escapeHtml(entity.domains)}">
                                    ${escapeHtml(entity.domains)}
                                </small>
                            </div>
                            ${ticketBadge}
                        </div>
                    `;
                } else {
                    html += `
                        <div class="combobox-item ${isSelected}" onmousedown="event.preventDefault(); selectFilterCombobox('customer', '${escapeHtml(entity.name)}');" onclick="selectFilterCombobox('customer', '${escapeHtml(entity.name)}');">
                            <span><i class="fa fa-envelope me-2" style="color: var(--accent);"></i> <strong>${escapeHtml(entity.name)}</strong></span>
                            ${ticketBadge}
                        </div>
                    `;
                }
            });
        } else {
            // Customer filter specifically has NO quick add feature; zero screen is a generic message
            html += `
                <div class="combobox-zero-state p-3 text-center">
                    <div class="zero-msg small text-muted"><i class="fa fa-magnifying-glass me-1"></i> No customer found matching "<strong>${escapeHtml(query || '')}</strong>"</div>
                </div>
            `;
        }
    }

    dropdown.innerHTML = html;
    dropdown.style.display = 'block';
}

function triggerFilterQuickAdd(type) {
    const inputId = type === 'assigned' ? 'filter-assigned-input' : 'filter-coworker-input';
    const input = document.getElementById(inputId);
    const query = input ? input.value.trim() : '';
    openQuickAddModal(type, query);
}

function handleFilterComboboxKeydown(e, type) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const inputId = type === 'assigned' ? 'filter-assigned-input' : (type === 'coworker' ? 'filter-coworker-input' : 'filter-customer-input');
        const input = document.getElementById(inputId);
        const query = input ? input.value.trim().toLowerCase() : '';
        if (!query) {
            selectFilterCombobox(type, null);
            return;
        }

        if (type === 'assigned') {
            const users = getFilterUsersList();
            const exact = users.find(u => u.username.toLowerCase() === query);
            if (exact) selectFilterCombobox('assigned', exact.username);
            else if (query === 'unassigned') selectFilterCombobox('assigned', 'Unassigned');
            else triggerFilterQuickAdd('assigned');
        } else if (type === 'coworker') {
            const users = getFilterUsersList();
            const exact = users.find(u => u.username.toLowerCase() === query);
            if (exact) selectFilterCombobox('coworker', exact.username);
            else if (query === 'none') selectFilterCombobox('coworker', 'None');
            else triggerFilterQuickAdd('coworker');
        } else if (type === 'customer') {
            const matchedGroup = (clientGroupsList || []).find(g => 
                (g.name && g.name.toLowerCase() === query) ||
                (g.domains && g.domains.toLowerCase().split(',').map(d => d.trim()).includes(query))
            );
            if (matchedGroup) {
                selectFilterCombobox('customer', matchedGroup.name);
                return;
            }
            const customerDomains = new Set();
            currentTickets.forEach(t => {
                if (t.customer_email && t.customer_email.includes('@')) {
                    const domain = t.customer_email.trim().split('@').pop().toLowerCase();
                    if (domain) customerDomains.add(domain);
                }
            });
            const exactDomain = Array.from(customerDomains).find(d => d === query);
            if (exactDomain) {
                selectFilterCombobox('customer', exactDomain);
            } else if (query) {
                selectFilterCombobox('customer', input.value.trim());
            }
        }
    } else if (e.key === 'Escape') {
        const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
        const dropdown = document.getElementById(dropdownId);
        if (dropdown) dropdown.style.display = 'none';
    }
}

function selectFilterCombobox(type, value) {
    if (filterComboboxBlurTimeout[type]) {
        clearTimeout(filterComboboxBlurTimeout[type]);
        filterComboboxBlurTimeout[type] = null;
    }

    const inputId = type === 'assigned' ? 'filter-assigned-input' : (type === 'coworker' ? 'filter-coworker-input' : 'filter-customer-input');
    const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
    const wrapperId = type === 'assigned' ? 'filterAssignedWrapper' : (type === 'coworker' ? 'filterCoworkerWrapper' : 'filterCustomerWrapper');

    const input = document.getElementById(inputId);
    const dropdown = document.getElementById(dropdownId);
    const wrapper = document.getElementById(wrapperId);

    if (type === 'assigned') {
        currentAssignmentFilter = value;
    } else if (type === 'coworker') {
        currentCoworkerFilter = value;
    } else if (type === 'customer') {
        currentCustomerFilter = value;
    }

    if (input) {
        input.value = value || '';
        input.dataset.activeFilter = value || '';
    }

    if (wrapper) {
        if (value) {
            wrapper.classList.add('has-filter');
        } else {
            wrapper.classList.remove('has-filter');
        }
    }

    if (dropdown) dropdown.style.display = 'none';
    displayTickets();
}

function clearFilterCombobox(type) {
    selectFilterCombobox(type, null);
}

function toggleSortDropdown(e) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    const dropdown = document.getElementById('sortFilterContent');
    const btn = document.getElementById('sortFilterBtn');
    if (!dropdown || !btn) return;

    closeAllFilterComboboxes();
    const isShown = dropdown.classList.contains('show');
    if (isShown) {
        dropdown.classList.remove('show');
        btn.classList.remove('open');
    } else {
        dropdown.classList.add('show');
        btn.classList.add('open');
    }
}

function setSortMode(mode, e) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    currentSortMode = mode;
    updateSortDropdownUI();
    const dropdown = document.getElementById('sortFilterContent');
    const btn = document.getElementById('sortFilterBtn');
    if (dropdown) dropdown.classList.remove('show');
    if (btn) btn.classList.remove('open');
    displayTickets();
}

function clearSortMode(e) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    currentSortMode = 'default';
    updateSortDropdownUI();
    const dropdown = document.getElementById('sortFilterContent');
    const btn = document.getElementById('sortFilterBtn');
    if (dropdown) dropdown.classList.remove('show');
    if (btn) btn.classList.remove('open');
    displayTickets();
}

function updateSortDropdownUI() {
    const btn = document.getElementById('sortFilterBtn');
    const text = document.getElementById('sortFilterText');
    const optDefault = document.getElementById('sortOptDefault');
    const optDueAsc = document.getElementById('sortOptDueAsc');

    if (!btn || !text) return;

    if (currentSortMode === 'due_asc') {
        btn.classList.add('has-filter', 'active-sort');
        text.innerHTML = '<i class="fa fa-clock me-1 text-warning"></i> Due: Urgency ↑ <span class="sort-clear-btn" role="button" onclick="clearSortMode(event)" title="Reset to default sort"><i class="fa fa-times"></i></span>';
        if (optDefault) optDefault.classList.remove('selected', 'active');
        if (optDueAsc) optDueAsc.classList.add('selected', 'active');
    } else {
        btn.classList.remove('has-filter', 'active-sort');
        text.innerHTML = '<i class="fa fa-arrow-down-wide-short me-1"></i> Sort: Recent';
        if (optDefault) optDefault.classList.add('selected', 'active');
        if (optDueAsc) optDueAsc.classList.remove('selected', 'active');
    }
}

// Global click listener to close filter comboboxes and sort menu on outside click
document.addEventListener('click', (e) => {
    const sortDropdown = document.getElementById('sortFilterDropdown');
    if (sortDropdown && !sortDropdown.contains(e.target)) {
        const content = document.getElementById('sortFilterContent');
        const btn = document.getElementById('sortFilterBtn');
        if (content) content.classList.remove('show');
        if (btn) btn.classList.remove('open');
    }

    ['assigned', 'coworker', 'customer'].forEach(type => {
        const wrapperId = type === 'assigned' ? 'filterAssignedWrapper' : (type === 'coworker' ? 'filterCoworkerWrapper' : 'filterCustomerWrapper');
        const dropdownId = type === 'assigned' ? 'filterAssignedDropdown' : (type === 'coworker' ? 'filterCoworkerDropdown' : 'filterCustomerDropdown');
        const wrapper = document.getElementById(wrapperId);
        const dropdown = document.getElementById(dropdownId);
        if (wrapper && !wrapper.contains(e.target) && dropdown) {
            dropdown.style.display = 'none';
        }
    });
});

function normalizeStatus(status) {
    if (!status) return 'Open';
    const statusLower = status.toLowerCase();

    if (statusLower === 'resolved' || statusLower === 'completed' || statusLower === 'closed') {
        return 'Closed';
    } else if (statusLower === 'review' || statusLower === 'pending review') {
        return 'Review';
    } else if (statusLower === 'ignore') {
        return 'Ignore';
    } else if (statusLower === 'pending' || statusLower === 'open' || statusLower === 'in progress') {
        return 'Open';
    }
    return 'Open'; // Default
}

function updateStats(stats) {
    const totalEl = document.getElementById('stat-total');
    const openEl = document.getElementById('stat-open');
    const closedEl = document.getElementById('stat-closed');
    if (totalEl) totalEl.textContent = stats.total || 0;
    if (openEl) openEl.textContent = stats.open || 0;
    if (closedEl) closedEl.textContent = stats.closed || 0;
}

function calculateWorkingHours(startDate, endDate) {
    let hours = 0;
    let current = new Date(startDate);
    const end = new Date(endDate);

    while (current < end) {
        const dayOfWeek = current.getDay();
        if (dayOfWeek !== 0 && dayOfWeek !== 6) {
            const nextHour = new Date(current.getTime() + 60 * 60 * 1000);
            if (nextHour <= end) {
                hours++;
            } else {
                hours += (end - current) / (1000 * 60 * 60);
                break;
            }
        }
        current = new Date(current.getTime() + 60 * 60 * 1000);
    }
    return hours;
}

function isUnanswered24h(ticket) {
    if (normalizeStatus(ticket.status) !== 'Open') return false;
    if (!ticket.messages || ticket.messages.length === 0) return false;
    const sortedMessages = [...ticket.messages].sort((a, b) =>
        new Date(b.timestamp) - new Date(a.timestamp)
    );
    const latestMessage = sortedMessages[0];
    const isFromCustomer = latestMessage.is_internal === false;
    if (!isFromCustomer) return false;
    const hasInternalReplyAfter = sortedMessages.some(msg => {
        const isInternal = msg.is_internal === true;
        return isInternal && new Date(msg.timestamp) > new Date(latestMessage.timestamp);
    });
    if (hasInternalReplyAfter) return false;
    const now = new Date();
    const messageTime = new Date(latestMessage.timestamp);
    const workingHours = calculateWorkingHours(messageTime, now);
    return workingHours > 24;
}

function isLongRunningOpen(ticket) {
    if (normalizeStatus(ticket.status) !== 'Open') return false;
    const now = new Date();
    const created = new Date(ticket.created_at);
    const workingHours = calculateWorkingHours(created, now);
    return workingHours > 48;
}

function formatTimeFirstAmPm(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return '';
    let hours = dateObj.getHours();
    const minutes = String(dateObj.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const strHours = String(hours).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const year = dateObj.getFullYear();
    return `${strHours}:${minutes} ${ampm}, ${day}-${month}-${year}`;
}

/**
 * Extracts a clean first name from a user identifier or session key.
 * e.g., 'bilal_khan_fcd03ee2' -> 'Bilal', 'tehsin_ghoniya' -> 'Tehsin'
 */
function getLockUserFirstName(userIdentifier) {
    if (!userIdentifier) return 'User';
    let str = String(userIdentifier).trim();
    if (str.includes('@')) {
        str = str.split('@')[0];
    }
    str = str.replace(/_[0-9a-fA-F]{6,16}$/, '');
    const parts = str.split(/[\s_.\-]+/).filter(Boolean);
    if (parts.length === 0) return str;
    const first = parts[0];
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

function displayTickets() {
    const container = document.getElementById('tickets');
    const searchInput = document.getElementById('search');
    const searchQuery = searchInput ? searchInput.value.toLowerCase() : '';

    const currentState = `${currentVisibility}|${currentFilter}|${currentAssignmentFilter}|${currentCoworkerFilter}|${currentCustomerFilter}|${currentSortMode}|${searchQuery}|${currentTimeRange}|${customFromDate}|${customToDate}`;
    if (lastDisplayState !== currentState) {
        currentPage = 1;
        lastDisplayState = currentState;
    }

    let processedTickets = currentTickets.map(ticket => {
        let latestMessageTime = ticket.last_updated || ticket.last_message_at || ticket.created_at;
        if (ticket.messages && ticket.messages.length > 0) {
            const messageTimestamps = ticket.messages.map(m => new Date(m.timestamp).getTime());
            latestMessageTime = new Date(Math.max(...messageTimestamps));
        }

        return {
            ...ticket,
            latestActivity: new Date(latestMessageTime)
        };
    });

    let startDate = null;
    let endDate = null;
    const now = new Date();

    if (currentTimeRange === 'today') {
        startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (currentTimeRange === 'week') {
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1); // start of week (Monday)
        startDate = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0, 0);
        endDate = new Date(now.getFullYear(), now.getMonth(), diff + 6, 23, 59, 59, 999);
    } else if (currentTimeRange === 'custom' && customFromDate && customToDate) {
        const parseDMY = (str) => {
            if (!str) return null;
            const parts = str.split('-');
            if (parts.length !== 3) return null;
            return new Date(parts[2], parts[1] - 1, parts[0]);
        };
        startDate = parseDMY(customFromDate);
        if (startDate) startDate.setHours(0,0,0,0);
        endDate = parseDMY(customToDate);
        if (endDate) endDate.setHours(23,59,59,999);
    }

    const filterByDateRange = (t) => {
        if (!startDate || !endDate) return true;
        const created = new Date(t.created_at);
        const active = t.latestActivity;
        return (created >= startDate && created <= endDate) || (active >= startDate && active <= endDate);
    };

    let filteredTickets = processedTickets;

    if (currentVisibility === 'mine') {
        filteredTickets = filteredTickets.filter(t => 
            t.assigned_to === currentUsername || 
            (t.co_worker && t.co_worker.trim().toLowerCase() === (currentUsername || '').trim().toLowerCase())
        );
    }

    if (typeof currentFilter !== 'undefined' && currentFilter !== 'all') {
        filteredTickets = filteredTickets.filter(t => {
            const status = normalizeStatus(t.status);
            if (currentFilter === 'Open') return status === 'Open' || status === 'Review';
            if (currentFilter === 'Closed') return status === 'Closed' || status === 'Ignore';
            return status === currentFilter;
        });
    }

    if (typeof currentAssignmentFilter !== 'undefined' && currentAssignmentFilter !== null) {
        filteredTickets = filteredTickets.filter(t => (t.assigned_to || 'Unassigned') === currentAssignmentFilter);
    }

    if (typeof currentCoworkerFilter !== 'undefined' && currentCoworkerFilter !== null) {
        filteredTickets = filteredTickets.filter(t => {
            if (currentCoworkerFilter === 'None') {
                return !t.co_worker || t.co_worker.trim() === '';
            }
            return t.co_worker === currentCoworkerFilter;
        });
    }

    if (typeof currentCustomerFilter !== 'undefined' && currentCustomerFilter !== null) {
        const targetDomains = getDomainsForCustomerFilter(currentCustomerFilter);
        filteredTickets = filteredTickets.filter(t => {
            if (!t.customer_email || !t.customer_email.includes('@')) return false;
            const ticketDomain = t.customer_email.trim().split('@').pop().toLowerCase();
            return targetDomains ? targetDomains.has(ticketDomain) : true;
        });
    }

    if (searchQuery) {
        filteredTickets = filteredTickets.filter(t => {
            const ticketDomain = (t.customer_email && t.customer_email.includes('@')) ? t.customer_email.trim().split('@').pop().toLowerCase() : '';
            const group = ticketDomain ? clientDomainToGroupMap.get(ticketDomain) : null;
            const groupName = group ? (group.name || '').toLowerCase() : '';

            return (t.customer_email && t.customer_email.toLowerCase().includes(searchQuery)) ||
                (groupName && groupName.includes(searchQuery)) ||
                (t.subject && t.subject.toLowerCase().includes(searchQuery)) ||
                (t.ticket_id && t.ticket_id.toLowerCase().includes(searchQuery)) ||
                (t.display_id && t.display_id.toLowerCase().includes(searchQuery)) ||
                (t.assigned_to && t.assigned_to.toLowerCase().includes(searchQuery)) ||
                (t.co_worker && t.co_worker.toLowerCase().includes(searchQuery)) ||
                (t.running_title && t.running_title.toLowerCase().includes(searchQuery));
        });
    }

    filteredTickets = filteredTickets.filter(filterByDateRange);

    let statsBase = processedTickets;
    if (currentVisibility === 'mine') {
        statsBase = statsBase.filter(t => 
            t.assigned_to === currentUsername || 
            (t.co_worker && t.co_worker.trim().toLowerCase() === (currentUsername || '').trim().toLowerCase())
        );
    }
    if (typeof currentAssignmentFilter !== 'undefined' && currentAssignmentFilter !== null) {
        statsBase = statsBase.filter(t => (t.assigned_to || 'Unassigned') === currentAssignmentFilter);
    }
    if (typeof currentCoworkerFilter !== 'undefined' && currentCoworkerFilter !== null) {
        statsBase = statsBase.filter(t => {
            if (currentCoworkerFilter === 'None') {
                return !t.co_worker || t.co_worker.trim() === '';
            }
            return t.co_worker === currentCoworkerFilter;
        });
    }
    if (typeof currentCustomerFilter !== 'undefined' && currentCustomerFilter !== null) {
        const targetDomains = getDomainsForCustomerFilter(currentCustomerFilter);
        statsBase = statsBase.filter(t => {
            if (!t.customer_email || !t.customer_email.includes('@')) return false;
            const ticketDomain = t.customer_email.trim().split('@').pop().toLowerCase();
            return targetDomains ? targetDomains.has(ticketDomain) : true;
        });
    }
    if (searchQuery) {
        statsBase = statsBase.filter(t => {
            const ticketDomain = (t.customer_email && t.customer_email.includes('@')) ? t.customer_email.trim().split('@').pop().toLowerCase() : '';
            const group = ticketDomain ? clientDomainToGroupMap.get(ticketDomain) : null;
            const groupName = group ? (group.name || '').toLowerCase() : '';

            return (t.customer_email && t.customer_email.toLowerCase().includes(searchQuery)) ||
                (groupName && groupName.includes(searchQuery)) ||
                (t.subject && t.subject.toLowerCase().includes(searchQuery)) ||
                (t.ticket_id && t.ticket_id.toLowerCase().includes(searchQuery)) ||
                (t.display_id && t.display_id.toLowerCase().includes(searchQuery)) ||
                (t.assigned_to && t.assigned_to.toLowerCase().includes(searchQuery)) ||
                (t.co_worker && t.co_worker.toLowerCase().includes(searchQuery)) ||
                (t.running_title && t.running_title.toLowerCase().includes(searchQuery));
        });
    }
    statsBase = statsBase.filter(filterByDateRange);

    const dynamicStats = {
        total: statsBase.filter(t => normalizeStatus(t.status) !== 'Ignore').length,
        open: statsBase.filter(t => {
            const s = normalizeStatus(t.status);
            return s === 'Open' || s === 'Review';
        }).length,
        closed: statsBase.filter(t => {
            const s = normalizeStatus(t.status);
            return s === 'Closed' || s === 'Ignore';
        }).length
    };
    updateStats(dynamicStats);

    if (currentSortMode === 'due_asc') {
        filteredTickets.sort((a, b) => {
            const getDueTimestamp = (t) => {
                if (!t || !t.co_worker_time_limit) return null;
                const time = new Date(t.co_worker_time_limit).getTime();
                return (isNaN(time) || time <= 0) ? null : time;
            };

            const aDue = getDueTimestamp(a);
            const bDue = getDueTimestamp(b);

            // Both have valid deadlines: soonest / most overdue first
            if (aDue !== null && bDue !== null) {
                if (aDue !== bDue) return aDue - bDue;
                return b.latestActivity - a.latestActivity;
            }
            // A has deadline, B does not: A comes first
            if (aDue !== null && bDue === null) return -1;
            // B has deadline, A does not: B comes first
            if (aDue === null && bDue !== null) return 1;

            // Neither has deadline: fallback to latest activity descending
            return b.latestActivity - a.latestActivity;
        });
    } else {
        filteredTickets.sort((a, b) => b.latestActivity - a.latestActivity);
    }

    if (filteredTickets.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">🔭</div>
                <h3>No tickets found</h3>
                <p>Try adjusting your filters</p>
            </div>
        `;
        return;
    }

    const totalRecords = filteredTickets.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
    
    if (currentPage > totalPages) {
        currentPage = totalPages;
    }
    
    const startIndex = (currentPage - 1) * pageSize;
    const endIndex = startIndex + pageSize;
    const ticketsToRender = filteredTickets.slice(startIndex, endIndex);

    const ticketCards = ticketsToRender.map(ticket => {
        const ticketId = escapeHtml(ticket.ticket_id || 'NO-ID');
        const displayId = escapeHtml(ticket.display_id || truncateTicketId(ticket.ticket_id || 'NO-ID'));
        const rowId = ticket.id;
        const assignedTo = escapeHtml(ticket.assigned_to || 'Unassigned');
        const subject = escapeHtml(ticket.subject || 'No Subject');
        const customerEmail = escapeHtml(ticket.customer_email || 'Unknown');
        const timestamp = formatDate(ticket.last_message_at || ticket.created_at);

        const status = normalizeStatus(ticket.status);
        const statusClass = status.toLowerCase();

        const showUnansweredBadge = false;
        const applyLongRunningTint = false;

        let slaCardClass = '';

        const isReopened = ticket.reopened === true;
        if (isReopened) {
            slaCardClass += ' reopened-tint';
        }

        const hasUnreadResponse = (ticket.has_unread_response === true || ticket.has_unread_response === 1) && status === 'Open';
        if (hasUnreadResponse) {
            slaCardClass += ' unread-tint';
        }

        const unansweredBadgeHtml = showUnansweredBadge ?
            '<span class="sla-badge-unanswered"><i class="fa fa-clock me-1"></i> Unanswered 24h+</span>' : '';

        const importantBadgeHtml = isReopened ?
            '<span class="important-badge"><i class="fa fa-redo me-1"></i> Reopened</span>' : '';

        const unreadBadgeHtml = hasUnreadResponse ?
            '<span class="unread-badge" title="New customer response unread"><i class="fa fa-star me-1"></i> New</span>' : '';

        const isLocked = ticket.locked_by && ticket.locked_by !== null;
        const lockClass = isLocked ? 'locked-by-other' : '';
        const lockUserFull = ticket.locked_by_username || ticket.locked_by || '';
        const lockFirstName = getLockUserFirstName(lockUserFull);
        const lockBadge = isLocked ? `<span class="ticket-lock-badge" title="Viewing: ${escapeHtml(lockUserFull)}"><i class="fa fa-eye lock-eye-icon"></i> <span class="lock-user-name">${escapeHtml(lockFirstName)}</span></span>` : '';

        // Co-Worker Badge
        const coWorker = ticket.co_worker ? escapeHtml(ticket.co_worker) : null;
        const coWorkerBadgeHtml = coWorker ?
            `<span class="coworker-badge" title="Co-Worker Collaborator"><i class="fa fa-user-friends me-1"></i> ${coWorker}</span>` : '';

        // Co-Worker Time Limit Badge
        let timeLimitBadgeHtml = '';
        if (ticket.co_worker_time_limit) {
            const deadline = new Date(ticket.co_worker_time_limit);
            const now = new Date();
            const diffMs = deadline - now;
            if (diffMs <= 0) {
                timeLimitBadgeHtml = `<span class="time-limit-badge tl-overdue" title="Deadline passed on ${formatTimeFirstAmPm(deadline)}"><i class="fa fa-exclamation-circle me-1"></i> Overdue</span>`;
            } else {
                const diffMins = Math.round(diffMs / 60000);
                const diffHours = Math.floor(diffMins / 60);
                if (diffHours < 2) {
                    timeLimitBadgeHtml = `<span class="time-limit-badge tl-warning" title="Deadline: ${formatTimeFirstAmPm(deadline)}"><i class="fa fa-exclamation-triangle me-1"></i> ${diffMins}m left</span>`;
                } else if (diffHours < 24) {
                    timeLimitBadgeHtml = `<span class="time-limit-badge tl-normal" title="Deadline: ${formatTimeFirstAmPm(deadline)}"><i class="fa fa-clock me-1"></i> ${diffHours}h left</span>`;
                } else {
                    const diffDays = Math.floor(diffHours / 24);
                    timeLimitBadgeHtml = `<span class="time-limit-badge tl-normal" title="Deadline: ${formatTimeFirstAmPm(deadline)}"><i class="fa fa-clock me-1"></i> ${diffDays}d left</span>`;
                }
            }
        }

        const runningTitle = ticket.running_title ? escapeHtml(ticket.running_title) : null;
        const runningTitleCommentHtml = runningTitle ? `
            <div class="ticket-comment-row" title="Comment: ${runningTitle}">
                <i class="fa fa-comment-dots comment-icon"></i>
                <span class="comment-label">Comment:</span>
                <span class="comment-text">${runningTitle}</span>
            </div>
        ` : '';

        const rawEmail = ticket.customer_email || '';
        const ticketDomain = rawEmail.includes('@') ? rawEmail.trim().split('@').pop().toLowerCase() : '';
        const clientGroup = ticketDomain ? clientDomainToGroupMap.get(ticketDomain) : null;
        const clientGroupHtml = clientGroup ?
            `<span class="ticket-client-group" style="font-weight: 600; color: #60a5fa;" title="Client Group: ${escapeHtml(clientGroup.name)}"><i class="fa fa-building me-1"></i> ${escapeHtml(clientGroup.name)}</span>` : '';

        return `
        <div class="ticket-card ${lockClass} ${slaCardClass}" data-ticket-id="${ticketId}" onclick="openTicket('${ticketId}', ${rowId})">
            <div class="btn-timeline" title="View Ticket Timeline (SLA)" onclick="event.stopPropagation(); showTimeline('${ticketId}', ${JSON.stringify(subject).replace(/"/g, '&quot;')}, '${displayId}')"><i class="fa fa-history"></i></div>
            <div class="ticket-header">
                <div class="ticket-id-row">
                    <span class="ticket-id" title="${ticketId}">${displayId}</span>
                    <span class="ticket-status-inline status-${statusClass}">
                        <span class="status-dot"></span>
                        <span class="status-name">${status}</span>
                    </span>
                    ${lockBadge}
                    ${unansweredBadgeHtml}
                    ${importantBadgeHtml}
                    ${unreadBadgeHtml}
                </div>
                <div class="ticket-meta-badges">
                    <span class="assignment-badge ${assignedTo === 'Unassigned' ? 'unassigned' : 'assigned'}"><i class="fa fa-user me-1"></i> ${assignedTo}</span>
                    ${coWorkerBadgeHtml}
                    ${timeLimitBadgeHtml}
                </div>
            </div>
            <div class="ticket-subject">${subject}</div>
            ${runningTitleCommentHtml}
            <div class="ticket-meta">
                ${clientGroupHtml}
                <span><i class="fa fa-envelope me-1"></i> ${customerEmail}</span>
                <span><i class="fa fa-calendar-alt me-1"></i> Last Replied: ${timestamp}</span>
            </div>
        </div>
        `;
    }).join('');

    let paginationHtml = '';
    if (totalPages > 1) {
        paginationHtml = `
            <div class="pagination-controls" style="display: flex; justify-content: space-between; align-items: center; width: 100%; padding: 15px 20px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 8px; margin-top: 20px;">
                <div style="color: var(--text-secondary); font-size: 0.9rem;">
                    Showing <strong>${startIndex + 1}-${Math.min(endIndex, totalRecords)}</strong> of <strong>${totalRecords}</strong> tickets
                </div>
                <div style="display: flex; gap: 10px; align-items: center;">
                    <button class="btn btn-sm btn-outline-secondary" onclick="currentPage--; displayTickets();" ${currentPage === 1 ? 'disabled' : ''} style="color: var(--text-primary); border-color: var(--border-color);">Previous</button>
                    <span style="font-weight: 500; font-size: 0.95rem; color: var(--text-primary);">Page ${currentPage} of ${totalPages}</span>
                    <button class="btn btn-sm btn-outline-secondary" onclick="currentPage++; displayTickets();" ${currentPage === totalPages ? 'disabled' : ''} style="color: var(--text-primary); border-color: var(--border-color);">Next</button>
                </div>
            </div>
        `;
    } else if (totalRecords > 0) {
        paginationHtml = `
            <div style="text-align: center; padding: 10px; color: var(--text-secondary); font-size: 0.85rem;">
                Showing all <strong>${totalRecords}</strong> tickets
            </div>
        `;
    }

    container.innerHTML = ticketCards + paginationHtml;
}

function renderTicketSkeleton() {
    // Skeleton for individual info items
    const fields = ['modal-ticket-id', 'modal-email', 'modal-date', 'modal-subject'];
    fields.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '<div class="skeleton skeleton-text" style="width: 150px; display: inline-block; vertical-align: middle;"></div>';
    });
    const wrapper = document.getElementById('modalSubjectWrapper');
    if (wrapper) wrapper.classList.remove('is-overflowing');

    const rtBadge = document.getElementById('modalRunningTitleBadge');
    const rtAddBtn = document.getElementById('btnAddRunningTitle');
    const rtEditBtn = document.getElementById('btnEditRunningTitle');
    const rtClearBtn = document.getElementById('btnClearRunningTitle');
    const rtInfo = document.getElementById('modal-info-running-title');
    const rtDisplay = document.getElementById('runningTitleDisplayMode');
    const rtEdit = document.getElementById('runningTitleEditMode');
    const secSubjectWrapper = document.getElementById('modalSecondarySubject');
    const mergeBadge = document.getElementById('mergeSuggestionBadge');
    if (mergeBadge) mergeBadge.style.display = 'none';
    if (rtBadge) rtBadge.style.display = 'none';
    if (rtEditBtn) rtEditBtn.style.display = 'none';
    if (rtClearBtn) rtClearBtn.style.display = 'none';
    if (rtAddBtn) rtAddBtn.style.display = 'none';
    if (rtInfo) rtInfo.innerHTML = '<div class="skeleton skeleton-text" style="width: 100px; display: inline-block; vertical-align: middle;"></div>';
    if (rtDisplay) rtDisplay.style.display = 'inline-flex';
    if (rtEdit) rtEdit.style.display = 'none';
    if (secSubjectWrapper) secSubjectWrapper.style.display = 'none';

    // Skeleton for message thread
    const threadContainer = document.getElementById('emailChainContainer');
    if (threadContainer) {
        threadContainer.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 1rem; width: 100%;">
                <div class="skeleton skeleton-bubble customer"></div>
                <div class="skeleton skeleton-bubble staff" style="align-self: flex-end;"></div>
                <div class="skeleton skeleton-bubble customer"></div>
            </div>
        `;
    }

    // Skeleton for draft editor (optional, but good for UX)
    // if (quillEditor) {
    //     quillEditor.root.innerHTML = '<div class="skeleton skeleton-text"></div><div class="skeleton skeleton-text"></div><div class="skeleton skeleton-text" style="width: 60%;"></div>';
    // }
}

function updateModalSubjectAutoScroll(subjectText) {
    const subjectEl = document.getElementById('modal-subject');
    const wrapperEl = document.getElementById('modalSubjectWrapper');
    if (!subjectEl) return;

    subjectEl.textContent = subjectText || 'No Subject';
    subjectEl.title = subjectText || 'No Subject';
    
    // Clear previous animation parameters
    subjectEl.classList.remove('animate-scroll');
    subjectEl.style.removeProperty('--scroll-distance');
    subjectEl.style.removeProperty('--scroll-duration');
    if (wrapperEl) wrapperEl.classList.remove('is-overflowing');

    // Measure after browser paint
    setTimeout(() => {
        if (!wrapperEl || !subjectEl) return;
        const textWidth = subjectEl.scrollWidth;
        const containerWidth = wrapperEl.clientWidth;
        const diff = textWidth - containerWidth;

        if (diff > 8) {
            wrapperEl.classList.add('is-overflowing');
            const scrollDistance = -(diff + 24);
            // Dynamic comfortable reading speed: ~32px per second + 4s pause time
            const duration = Math.max(6, Math.round((diff / 32) + 4));
            
            subjectEl.style.setProperty('--scroll-distance', `${scrollDistance}px`);
            subjectEl.style.setProperty('--scroll-duration', `${duration}s`);
            subjectEl.classList.add('animate-scroll');
        }
    }, 150);
}

window.addEventListener('resize', () => {
    const modal = document.getElementById('ticketModal');
    if (modal && modal.classList.contains('active')) {
        const subjectEl = document.getElementById('modal-subject');
        if (subjectEl && subjectEl.textContent) {
            updateModalSubjectAutoScroll(subjectEl.textContent);
        }
    }
});

async function openTicket(ticketId, rowNumber) {
    currentTicketRow = rowNumber;
    currentTicketIdStr = ticketId;

    // Show modal and skeleton immediately
    document.getElementById('ticketModal').classList.add('active');
    renderTicketSkeleton();

    let ticket = null;
    try {
        const res = await fetch(`/api/get_ticket/${encodeURIComponent(ticketId)}`);
        if (res.ok) {
            ticket = await res.json();
        }
    } catch (err) {
        console.error("Error fetching ticket details:", err);
    }

    if (!ticket) {
        ticket = currentTickets.find(t => t.id === rowNumber || t.ticket_id === ticketId);
    }

    if (!ticket) {
        closeModal();
        return;
    }

    if (!currentTicketRow && ticket && (ticket.id || ticket.row_id)) {
        currentTicketRow = ticket.id || ticket.row_id;
    }

    if (!assignableUsersList || assignableUsersList.length === 0) {
        loadAssignableUsers();
    }

    currentTicketStatus = normalizeStatus(ticket.status);

    initializeEditor();
    resetInlineUploadsForTicket();
    closeDevOpsCreateDrawer();
    clearEmailPendingAttachments();

    toggleComposerFullscreen(false);
    const rightPanel = document.getElementById('rightPanel');
    if (rightPanel) {
        isRightPanelCollapsed = true;
        rightPanel.classList.add('collapsed');
    }
    selectedReplyMessageId = null;
    defaultReplyMessageId = null;
    window.currentTicketMessages = [];
    updateReplyTargetComposerUi();

    const emailToEl = document.getElementById('emailTo');
    if (emailToEl) {
        const toVal = testMode ? testEmail : (ticket.customer_email || '');
        emailToEl.value = toVal;
        if (tagInputs['emailTo']) {
            tagInputs['emailTo'].setValues(toVal ? [toVal] : []);
        }
        if (testMode) {
            emailToEl.readOnly = true;
            emailToEl.classList.add('test-mode-input');
            emailToEl.title = "Email redirected to test receiver in Test Mode";
        } else {
            emailToEl.readOnly = false;
            emailToEl.classList.remove('test-mode-input');
            emailToEl.style.backgroundColor = "";
            emailToEl.style.cursor = "";
            emailToEl.title = "";
        }
    }
    updateModalSubjectAutoScroll(ticket.subject || 'No Subject');
    document.getElementById('modal-ticket-id').textContent = ticket.display_id || truncateTicketId(ticket.ticket_id || 'NO-ID');
    document.getElementById('modal-ticket-id').title = ticket.ticket_id || 'NO-ID';
    document.getElementById('modal-email').textContent = ticket.customer_email || 'Unknown';
    document.getElementById('modal-date').textContent = formatDate(ticket.last_updated);
    const legacySelect = document.getElementById('modal-assignment');
    if (legacySelect) legacySelect.value = ticket.assigned_to || '';

    const assignedInput = document.getElementById('modal-assigned-input');
    if (assignedInput) {
        const userVal = (ticket.assigned_to && ticket.assigned_to !== 'Unassigned') ? ticket.assigned_to : '';
        assignedInput.value = userVal;
        assignedInput.dataset.activeUser = userVal;
    }

    const coworkerInput = document.getElementById('modal-coworker-input');
    if (coworkerInput) {
        const cwVal = ticket.co_worker || '';
        coworkerInput.value = cwVal;
        coworkerInput.dataset.activeUser = cwVal;
    }

    const infoCoworker = document.getElementById('modal-info-coworker');
    if (infoCoworker) {
        infoCoworker.textContent = ticket.co_worker || 'None';
    }

    const infoTimeLimit = document.getElementById('modal-info-timelimit');
    if (infoTimeLimit) {
        if (ticket.co_worker_time_limit) {
            infoTimeLimit.textContent = formatTimeFirstAmPm(new Date(ticket.co_worker_time_limit));
        } else {
            infoTimeLimit.textContent = 'None';
        }
    }

    if (typeof updateTimeLimitControls === 'function') {
        updateTimeLimitControls(ticket.co_worker_time_limit);
    }

    updateModalRunningTitle(ticket.running_title, ticket.subject);

    document.body.classList.add('modal-open');

    pendingReplyDraftHtml = ticket.ai_draft ? sanitizeRichEditorHtml(ticket.ai_draft) : '';
    pendingReplyEditable = !ticket.locked_by;

    if (!replyEditor && typeof initRichEditors === 'function' && window.RoosterModules) {
        initRichEditors();
    }
    if (replyEditor) {
        replyEditor.commands.setContent(pendingReplyDraftHtml);
        pendingReplyDraftHtml = null;
    }

    // Reset email outbound attachments
    clearEmailPendingAttachments();

    // Load linked Azure DevOps work items for this ticket
    const devopsMenu = document.getElementById('devopsDropdownMenu');
    if (devopsMenu) devopsMenu.classList.add('d-none');
    loadLinkedDevOpsItems(ticketId);
    loadMergeSuggestions(ticketId);

    const statusSelect = document.getElementById('modal-status');
    if (statusSelect) {
        statusSelect.value = currentTicketStatus;
    }

    const lockStatus = document.getElementById('lockStatus');
    const btnSave = document.getElementById('btnSave');
    const btnSend = document.getElementById('btnSend');

    if (ticket.locked_by) {
        isTicketLocked = true;
        if (lockStatus) {
            const lockUser = ticket.locked_by_username || ticket.locked_by;
            const firstName = getLockUserFirstName(lockUser);
            lockStatus.innerHTML = `<i class="fa fa-eye me-1"></i> Locked by ${escapeHtml(firstName)}`;
            lockStatus.title = `Locked by ${lockUser}`;
            lockStatus.classList.add('active');
        }
        if (replyEditor) replyEditor.setEditable(false);
        if (btnSave) btnSave.disabled = true;
        if (btnSend) btnSend.disabled = true;
        if (statusSelect) statusSelect.disabled = true;
        const btnAddRt = document.getElementById('btnAddRunningTitle');
        const btnEditRt = document.getElementById('btnEditRunningTitle');
        const btnClearRt = document.getElementById('btnClearRunningTitle');
        if (btnAddRt) btnAddRt.disabled = true;
        if (btnEditRt) btnEditRt.disabled = true;
        if (btnClearRt) btnClearRt.disabled = true;
    } else {
        isTicketLocked = false;
        if (lockStatus) {
            lockStatus.classList.remove('active');
        }
        if (replyEditor) replyEditor.setEditable(true);
        if (btnSave) btnSave.disabled = false;
        if (btnSend) btnSend.disabled = false;
        if (statusSelect) statusSelect.disabled = false;
        const btnAddRt = document.getElementById('btnAddRunningTitle');
        const btnEditRt = document.getElementById('btnEditRunningTitle');
        const btnClearRt = document.getElementById('btnClearRunningTitle');
        if (btnAddRt) btnAddRt.disabled = false;
        if (btnEditRt) btnEditRt.disabled = false;
        if (btnClearRt) btnClearRt.disabled = false;

        if (socket && socket.connected) {
            socket.emit('lock_ticket', { ticket_id: ticketId });
        }
    }

    const emailChainContainer = document.getElementById('emailChainContainer');

    try {
        const res = await fetch(`/api/ticket_messages/${ticketId}`);
        if (!res.ok) throw new Error("Failed to fetch messages");
        const data = await res.json();
        const messages = data.messages || [];

        if (ticket) ticket.messages = messages;
        const currentActive = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        if (currentActive) currentActive.messages = messages;
        window.currentTicketMessages = messages;

        renderThread(messages, data.default_reply_message_id);
        populateEmailTicketChips(messages);
        dismissNewEmailConfirmation();

        const emailCC = document.getElementById('emailCC');
        const emailBCC = document.getElementById('emailBCC');
        const ccField = document.getElementById('ccField');
        const bccField = document.getElementById('bccField');

        if (emailCC && emailBCC && ccField && bccField) {
            if (testMode) {
                const ccVal = testCC || '';
                emailCC.value = ccVal;
                emailBCC.value = '';
                if (tagInputs['emailCC']) tagInputs['emailCC'].setValues(ccVal ? [ccVal] : []);
                if (tagInputs['emailBCC']) tagInputs['emailBCC'].setValues([]);
                if (testCC) ccField.classList.remove('hidden');
                else ccField.classList.add('hidden');
                bccField.classList.add('hidden');
            } else if (messages.length > 0) {
                const latestCustomerMsg = findLatestCustomerFacingMessage(messages);
                const ccVal = latestCustomerMsg ? (latestCustomerMsg.cc || '') : '';
                const bccVal = latestCustomerMsg ? (latestCustomerMsg.bcc || '') : '';
                emailCC.value = ccVal;
                emailBCC.value = bccVal;
                if (tagInputs['emailCC']) tagInputs['emailCC'].setValues(extractEmailAddresses(ccVal));
                if (tagInputs['emailBCC']) tagInputs['emailBCC'].setValues(extractEmailAddresses(bccVal));

                if (emailCC.value) ccField.classList.remove('hidden');
                else ccField.classList.add('hidden');

                if (emailBCC.value) bccField.classList.remove('hidden');
                else bccField.classList.add('hidden');
            } else {
                emailCC.value = '';
                emailBCC.value = '';
                if (tagInputs['emailCC']) tagInputs['emailCC'].setValues([]);
                if (tagInputs['emailBCC']) tagInputs['emailBCC'].setValues([]);
                ccField.classList.add('hidden');
                bccField.classList.add('hidden');
            }
        }

    } catch (err) {
        console.error("Error fetching messages:", err);
        emailChainContainer.innerHTML = '<p style="color:red; padding:10px;">Error loading thread.</p>';
    }
}

/**
 * Select the most recent customer-facing message in a thread so internal
 * team emails never leak into reply CC/BCC headers.
 *
 * @param {Array<Object>} messages - Thread messages
 * @returns {Object|null} Latest customer-facing message or null
 */
function findLatestCustomerFacingMessage(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return null;

    const domainInfo = getCustomerGroupAndStaffDomains();
    const customerDomains = domainInfo.customerOnlyDomains;
    const sorted = [...messages].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    const matchesCustomerDomain = (emailList) => emailList.some(addr => {
        const domain = addr.split('@').pop().toLowerCase().trim();
        if (!domain || domain === 'greenwaresolutions.com') return false;
        if (customerDomains.size === 0) return true;
        return customerDomains.has(domain) || [...customerDomains].some(d => domain.endsWith('.' + d));
    });

    for (const msg of sorted) {
        const toAddrs = extractEmailAddresses(msg.to_email || msg.to || '');
        const senderAddrs = extractEmailAddresses(msg.sender || '');
        const hasCustomerInTo = matchesCustomerDomain(toAddrs);
        const isCustomerInbound = !msg.is_internal && matchesCustomerDomain(senderAddrs);
        if (hasCustomerInTo || isCustomerInbound) {
            return msg;
        }
    }

    return sorted.find(m => !m.is_internal) || null;
}

async function changeTicketStatus() {
    if (isTicketLocked) return;
    const statusSelect = document.getElementById('modal-status');
    if (!statusSelect) return;
    const newStatus = statusSelect.value;
    
    if (!confirm(`Are you sure you want to change ticket status to ${newStatus}?`)) {
        statusSelect.value = currentTicketStatus;
        return;
    }

    try {
        const response = await fetch('/api/toggle_ticket_status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_number: currentTicketRow,
                ticket_id: currentTicketIdStr,
                status: newStatus
            })
        });

        if (response.ok) {
            const data = await response.json();
            currentTicketStatus = data.new_status;
            statusSelect.value = currentTicketStatus;

            if (currentTicketStatus === 'Closed') {
                closeModal();
            }

            loadTickets();
        } else {
            alert('Failed to update ticket status.');
            statusSelect.value = currentTicketStatus;
        }
    } catch (error) {
        console.error('Error changing status:', error);
        alert('Error updating ticket status.');
        statusSelect.value = currentTicketStatus;
    }
}

function escapeHtml(text) {
    if (text === null || text === undefined) return "";
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Fix CID image replacement regex and content_type suffix - start
function processCidImages(body, cidMap) {
    if (!body) return '';
    let newBody = body;

    if (!cidMap || Object.keys(cidMap).length === 0) return body;

    const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Sort by longest key first to prevent prefix matching bugs (e.g. image001.png matching before image001.png@01DD...)
    const sortedCids = Object.keys(cidMap).sort((a, b) => b.length - a.length);

    sortedCids.forEach(cid => {
        const att = cidMap[cid];
        const rawCt = (att.ct || '').split('@')[0].trim();
        const viewUrl = `${window.location.origin}/api/view_attachment?message_id=${encodeURIComponent(att.msgId)}&attachment_id=${encodeURIComponent(att.id)}&filename=${encodeURIComponent(att.name || 'image')}&content_type=${encodeURIComponent(rawCt || 'image/png')}`;

        const escapedCid = escapeRegExp(cid);
        const encodedCid = escapeRegExp(cid.replace(/@/g, '%40'));

        // Match cid:cid, cid:<cid>, cid:cid@domain, cid:cid%40domain
        const pattern = new RegExp(`cid:<?(?:${escapedCid}|${encodedCid})(?:@[^"'>\\s]*)?>?`, 'gi');
        newBody = newBody.replace(pattern, viewUrl);
    });

    return newBody;
}
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Fix CID image replacement regex and content_type suffix - end

// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Render Gmail style attachment tiles with lazy thumbnails - start
function renderAttachments(attachments, messageId) {
    let attachmentsHtml = '';
    let attList = [];
    try {
        if (attachments) {
            attList = typeof attachments === 'string' ? JSON.parse(attachments) : attachments;
        }
    } catch (e) { console.error('Attachment parse error', e); }

    if (attList.length > 0) {
        attachmentsHtml = '<div class="message-attachments" style="margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border-color);">';
        attachmentsHtml += '<div style="font-weight: 600; margin-bottom: 0.5rem; font-size: 0.9rem; color: var(--text-secondary);">Attachments:</div>';
        attachmentsHtml += '<div class="attachments-grid">';

        attList.forEach((att, idx) => {
            const attName = escapeHtml(att.name || 'file');
            let effectiveCt = (att.content_type || '').split('@')[0].split(';')[0].trim();
            if (!effectiveCt || effectiveCt === 'application/octet-stream') {
                const ext = (att.name || '').split('.').pop().toLowerCase();
                const mimeMap = {
                    png: 'image/png',
                    jpg: 'image/jpeg',
                    jpeg: 'image/jpeg',
                    gif: 'image/gif',
                    webp: 'image/webp',
                    bmp: 'image/bmp',
                    svg: 'image/svg+xml',
                    pdf: 'application/pdf'
                };
                if (mimeMap[ext]) effectiveCt = mimeMap[ext];
            }

            const isImage = (effectiveCt && effectiveCt.startsWith('image/')) || /\.(jpg|jpeg|png|gif|webp|bmp|svg|ico)$/i.test(att.name || '');
            const isPDF = effectiveCt === 'application/pdf' || (att.name && att.name.toLowerCase().endsWith('.pdf'));
            const isTable = (att.name && /\.(xlsx|xls|csv|tsv)$/i.test(att.name));
            const isDoc = (att.name && /\.(docx|doc|txt)$/i.test(att.name));
            const isPreviewable = isImage || isPDF;

            let previewContent = '';
            if (isImage) {
                const thumbUrl = `/api/view_attachment?message_id=${encodeURIComponent(messageId || '')}&attachment_id=${encodeURIComponent(att.id)}&filename=${encodeURIComponent(att.name || 'image')}&content_type=${encodeURIComponent(effectiveCt || '')}`;
                previewContent = `
                    <img loading="lazy" src="${thumbUrl}" class="attachment-tile-img" alt="${attName}" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';" />
                    <div class="attachment-tile-icon" style="display: none;">🖼️</div>
                `;
            } else if (isPDF) {
                previewContent = '<div class="attachment-tile-icon">📕</div>';
            } else if (isTable) {
                previewContent = '<div class="attachment-tile-icon">📊</div>';
            } else if (isDoc) {
                previewContent = '<div class="attachment-tile-icon">📄</div>';
            } else {
                previewContent = '<div class="attachment-tile-icon">📁</div>';
            }

            attachmentsHtml += `
                <div class="attachment-tile" 
                     ${isPreviewable ? `data-att-id="${escapeHtml(att.id)}" data-msg-id="${escapeHtml(messageId || '')}" data-filename="${attName}" data-type="${escapeHtml(effectiveCt || '')}" onclick="event.stopPropagation(); handlePreviewClick(this)" title="Click to preview ${attName}"` : `title="${attName}"`}>
                    <div class="attachment-tile-preview">
                        ${previewContent}
                        ${isPreviewable ? `
                        <div class="attachment-tile-overlay">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                            <span>Preview</span>
                        </div>` : ''}
                    </div>
                    <div class="attachment-tile-info">
                        <div class="attachment-tile-name" title="${attName}">${attName}</div>
                        <div class="attachment-tile-footer">
                            <span>${formatFileSize(att.size)}</span>
                            <button type="button" 
                                    class="attachment-tile-download-btn" 
                                    title="Download ${attName}" 
                                    onclick="event.stopPropagation(); downloadAttachment('${escapeHtml(att.id)}', '${escapeHtml(messageId || '')}', '${attName}')">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        });

        attachmentsHtml += '</div></div>';
    }
    return attachmentsHtml;
}
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Render Gmail style attachment tiles with lazy thumbnails - end

function toggleMessage(card, e) {
    if (window.getSelection().toString()) return;
    if (e.target.closest('.message-body')) {
        return;
    }

    if (e.target.closest('a') || e.target.closest('button') || e.target.closest('.quoted-text-btn')) {
        return;
    }
    const body = card.querySelector('.message-body');
    const isHiding = body.classList.contains('visible');

    if (isHiding) {
        body.classList.remove('visible');
        card.classList.remove('expanded');
    } else {
        body.classList.add('visible');
        card.classList.add('expanded');

        const iframes = body.querySelectorAll('iframe');
        iframes.forEach(ifr => {
            if (ifr.contentWindow) {
                ifr.contentWindow.postMessage('trigger-resize', '*');
            }
        });
    }
}

// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Upgraded Email Chain UI with Avatars and Time-Gap Dividers - start
function getSenderInitials(sender) {
    if (!sender) return '?';
    const clean = sender.replace(/<.*?>/g, '').replace(/["']/g, '').trim();
    const parts = clean.split(/[\s.@_]+/).filter(p => p.length > 0 && !['com', 'net', 'org', 'io', 'in'].includes(p.toLowerCase()));
    if (parts.length >= 2) {
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return (clean[0] || '?').toUpperCase();
}

function getInternalMailDomain() {
    return (
        globalConfig && globalConfig.USER_EMAIL && globalConfig.USER_EMAIL.includes('@')
            ? globalConfig.USER_EMAIL.split('@').pop().toLowerCase().trim()
            : 'greenwaresolutions.com'
    );
}

/**
 * Determine whether a staff/logged message was sent strictly between internal addresses
 * (no non-internal recipient in To:).
 *
 * @param {Object} msg - Thread message object
 * @returns {boolean} True when internal-only
 */
function isInternalOnlyMessage(msg) {
    if (!msg || !msg.is_internal) return false;
    const internalDomain = getInternalMailDomain();
    const toAddrs = extractEmailAddresses(msg.to_email || msg.to || '');
    if (toAddrs.length > 0) {
        return toAddrs.every(addr => addr.split('@').pop().toLowerCase() === internalDomain);
    }
    const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
    const custAddrs = extractEmailAddresses(activeTicket && activeTicket.customer_email ? activeTicket.customer_email : '');
    if (custAddrs.length > 0) {
        return custAddrs.every(addr => addr.split('@').pop().toLowerCase() === internalDomain);
    }
    return true;
}

function dismissInternalReplyWarning() {
    const banner = document.getElementById('internalReplyWarningBanner');
    if (banner) banner.classList.add('d-none');
}

function updateReplyTargetComposerUi() {
    const contextBar = document.getElementById('replyTargetContextBar');
    const warningBanner = document.getElementById('internalReplyWarningBanner');
    const messages = Array.isArray(window.currentTicketMessages) ? window.currentTicketMessages : [];
    const targetMsg = selectedReplyMessageId
        ? messages.find(m => String(m.message_id || '') === selectedReplyMessageId)
        : null;

    if (contextBar) {
        if (messages.length === 0) {
            contextBar.classList.add('d-none');
            contextBar.innerHTML = '';
        } else if (targetMsg) {
            const senderLabel = escapeHtml((targetMsg.sender || 'Unknown').trim());
            const timeLabel = escapeHtml(formatDate(targetMsg.timestamp));
            contextBar.classList.remove('d-none', 'is-empty');
            contextBar.innerHTML = `
                <span class="reply-context-info" title="Reply threads onto ${senderLabel}">
                    <i class="fa fa-reply me-1"></i>
                    <span>Replying to: <strong>${senderLabel}</strong> · ${timeLabel}</span>
                </span>
                <button type="button" class="reply-context-view-btn" onclick="scrollToSelectedReplyMessage()" title="Scroll to selected email">
                    <i class="fa fa-crosshairs me-1"></i>View
                </button>
            `;
        } else {
            contextBar.classList.remove('d-none');
            contextBar.classList.add('is-empty');
            contextBar.innerHTML = `
                <span class="reply-context-info">
                    <i class="fa fa-circle-info me-1"></i>
                    <span>No customer email selected — select one with <i class="fa fa-arrow-right mx-1"></i> or send as a new thread</span>
                </span>
            `;
        }
    }

    if (warningBanner) {
        if (targetMsg && isInternalOnlyMessage(targetMsg)) {
            warningBanner.classList.remove('d-none');
        } else {
            warningBanner.classList.add('d-none');
        }
    }
}

function scrollToSelectedReplyMessage() {
    if (!selectedReplyMessageId) return;
    const cards = document.querySelectorAll('#emailChainContainer .message-card');
    for (const card of cards) {
        if (card.dataset.messageId === selectedReplyMessageId) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            break;
        }
    }
}

function updateReplyTargetHighlight() {
    const cards = document.querySelectorAll('#emailChainContainer .message-card');
    cards.forEach(card => {
        const msgId = card.dataset.messageId || '';
        const isTarget = Boolean(msgId && selectedReplyMessageId && msgId === selectedReplyMessageId);
        card.classList.toggle('reply-target-active', isTarget);

        const actions = card.querySelector('.msg-header-actions');
        if (actions) {
            let badge = actions.querySelector('.reply-target-badge');
            if (isTarget && !badge) {
                badge = document.createElement('span');
                badge.className = 'reply-target-badge';
                badge.title = 'Your reply will thread onto and quote this email';
                badge.innerHTML = '<i class="fa fa-reply me-1"></i>Replying here';
                actions.insertBefore(badge, actions.firstChild);
            } else if (!isTarget && badge) {
                badge.remove();
            }

            const btn = actions.querySelector('.msg-reply-select-btn');
            if (btn) {
                btn.classList.toggle('is-selected', isTarget);
                btn.title = isTarget ? 'Selected email for reply' : 'Reply to this email';
            }
        }
    });
    updateReplyTargetComposerUi();
}

function selectReplyTargetMessage(messageId) {
    if (!messageId || String(messageId).startsWith('sent_')) return;

    selectedReplyMessageId = String(messageId);
    updateReplyTargetHighlight();

    const rightPanel = document.getElementById('rightPanel');
    if (rightPanel) {
        isRightPanelCollapsed = false;
        rightPanel.classList.remove('collapsed');
    }

    // Preserve user-edited recipients; only auto-fill an external counterparty when To is empty or internal-only
    if (!testMode && Array.isArray(window.currentTicketMessages)) {
        const internalDomain = (
            globalConfig && globalConfig.USER_EMAIL && globalConfig.USER_EMAIL.includes('@')
                ? globalConfig.USER_EMAIL.split('@').pop().toLowerCase().trim()
                : 'greenwaresolutions.com'
        );
        const emailToEl = document.getElementById('emailTo');
        const currentToAddrs = extractEmailAddresses(emailToEl ? emailToEl.value : '');
        const needsExternalTo = currentToAddrs.length === 0 || currentToAddrs.every(a => a.split('@').pop() === internalDomain);

        if (needsExternalTo) {
            const targetMsg = window.currentTicketMessages.find(m => String(m.message_id || '') === selectedReplyMessageId);
            if (targetMsg) {
                const candidates = [
                    ...extractEmailAddresses(targetMsg.sender || ''),
                    ...extractEmailAddresses(targetMsg.to_email || targetMsg.to || ''),
                    ...extractEmailAddresses(targetMsg.cc || '')
                ];
                const externalAddr = candidates.find(a => a.split('@').pop() !== internalDomain);
                if (externalAddr && emailToEl) {
                    emailToEl.value = externalAddr;
                    if (tagInputs['emailTo']) {
                        tagInputs['emailTo'].setValues([externalAddr]);
                    }
                }
            }
        }
    }

    if (replyEditor && !isTicketLocked) {
        replyEditor.commands.focus();
    }
}

function renderThread(messages, serverDefaultReplyId) {
    const container = document.getElementById('emailChainContainer');
    if (!messages || messages.length === 0) {
        selectedReplyMessageId = null;
        defaultReplyMessageId = null;
        container.innerHTML = '<div style="text-align:center; padding: 2rem; color: var(--text-secondary);"><span style="font-size: 2rem; display:block; margin-bottom: 0.5rem;"><i class="fa fa-inbox"></i></span>No conversation history found.</div>';
        updateReplyTargetComposerUi();
        return;
    }

    if (serverDefaultReplyId !== undefined) {
        defaultReplyMessageId = serverDefaultReplyId ? String(serverDefaultReplyId) : null;
    }

    const sortedMessages = [...messages].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    container.innerHTML = '';

    // Deduplicate thread messages: only collapse synthetic dashboard placeholders (sent_%) against confirmed Graph API messages
    const uniqueMessages = [];
    sortedMessages.forEach(m => {
        const msgIdStr = String(m.message_id || '');
        if (msgIdStr.startsWith('sent_')) {
            const hasRealCounterpart = sortedMessages.some(other => {
                const otherId = String(other.message_id || '');
                if (otherId.startsWith('sent_') || otherId === msgIdStr) return false;
                if ((other.sender || '').toLowerCase() !== (m.sender || '').toLowerCase()) return false;
                const timeDiff = Math.abs(new Date(other.timestamp).getTime() - new Date(m.timestamp).getTime());
                if (timeDiff > 900000) return false;
                const snippet1 = (m.body_text || '').slice(0, 100).trim().toLowerCase();
                const snippet2 = (other.body_text || '').slice(0, 100).trim().toLowerCase();
                return snippet1 && snippet2 && snippet1 === snippet2;
            });
            if (hasRealCounterpart) return;
        }
        uniqueMessages.push(m);
    });

    const validGraphIds = new Set(
        uniqueMessages
            .map(m => String(m.message_id || ''))
            .filter(id => id && !id.startsWith('sent_'))
    );
    if (!selectedReplyMessageId || !validGraphIds.has(selectedReplyMessageId)) {
        selectedReplyMessageId = (defaultReplyMessageId && validGraphIds.has(defaultReplyMessageId))
            ? defaultReplyMessageId
            : null;
    }

    const globalCidMap = {};
    uniqueMessages.forEach(m => {
        try {
            const atts = typeof m.attachments === 'string' ? JSON.parse(m.attachments) : (m.attachments || []);
            atts.forEach(a => {
                if (a.content_id) {
                    const cleanCid = a.content_id.replace(/^<|>$/g, '').trim();
                    globalCidMap[cleanCid] = { id: a.id, msgId: m.message_id, name: a.name, ct: a.content_type };
                }
                if (a.name) {
                    const cleanName = a.name.trim();
                    if (!globalCidMap[cleanName]) {
                        globalCidMap[cleanName] = { id: a.id, msgId: m.message_id, name: a.name, ct: a.content_type };
                    }
                }
            });
        } catch (e) { }
    });

    uniqueMessages.forEach((msg, index) => {
        // Calculate time gap with previous message in timeline (which is index + 1 in descending list)
        if (index > 0) {
            const prevMsg = uniqueMessages[index - 1];
            const prevTime = new Date(prevMsg.timestamp).getTime();
            const currTime = new Date(msg.timestamp).getTime();
            const diffMs = prevTime - currTime;
            if (diffMs > 3600000) { // > 1 hour gap
                const hours = Math.round(diffMs / 3600000);
                const gapText = hours < 24 ? `⏱️ ${hours} hours later` : `📅 ${Math.round(hours / 24)} days later`;
                const divider = document.createElement('div');
                divider.className = 'time-gap-divider';
                divider.innerHTML = `<span class="time-gap-badge">${gapText}</span>`;
                container.appendChild(divider);
            }
        }

        const msgIdStr = String(msg.message_id || '');
        const canReplyToMsg = Boolean(msgIdStr && !msgIdStr.startsWith('sent_'));
        const isReplyTarget = canReplyToMsg && selectedReplyMessageId === msgIdStr;
        const internalOnly = isInternalOnlyMessage(msg);
        const roleBadgeClass = !msg.is_internal
            ? 'bg-warning text-dark'
            : (internalOnly ? 'bg-secondary' : 'bg-primary');
        const roleBadgeHtml = !msg.is_internal
            ? '<i class="fa fa-user me-1"></i> Customer Message'
            : (internalOnly
                ? '<i class="fa fa-lock me-1"></i> Internal Only'
                : '<i class="fa fa-paper-plane me-1"></i> Sent to Customer');

        const messageCard = document.createElement('div');
        messageCard.className = `message-card ${msg.is_internal ? 'internal-note' : 'customer-message'}${isReplyTarget ? ' reply-target-active' : ''}`;
        if (msgIdStr) messageCard.dataset.messageId = msgIdStr;
        if (index === 0) messageCard.classList.add('expanded');

        let rawSender = (msg.sender || '').trim();
        const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        if (!rawSender || rawSender.toLowerCase() === 'unknown') {
            if (msg.is_internal) {
                rawSender = globalConfig.USER_EMAIL || 'support@greenwaresolutions.com';
            } else if (activeTicket && activeTicket.customer_email) {
                rawSender = activeTicket.customer_email;
            } else {
                rawSender = 'Customer';
            }
        }
        const sender = escapeHtml(rawSender);
        const initials = getSenderInitials(rawSender);
        const timestamp = formatDate(msg.timestamp);
        const processedBody = processCidImages(msg.body_html || msg.body || msg.body_text || '', globalCidMap);
        const rawBody = (processedBody || '').trim();

        let displayBody = rawBody;
        let threadSplit = -1;

        const splitters = [/From:\s.+/i, /Sent:\s.+/i, /________________________________/];
        for (let reg of splitters) {
            const match = displayBody.match(reg);
            if (match && (threadSplit === -1 || match.index < threadSplit)) {
                threadSplit = match.index;
            }
        }

        let mainContent = displayBody;
        let threadContent = '';
        if (threadSplit !== -1) {
            mainContent = displayBody.substring(0, threadSplit).trim();
            threadContent = displayBody.substring(threadSplit).trim();
        }

        const sanitizeConfig = {
            ADD_TAGS: ['style', 'meta', 'link', 'xml', 'base', 'head', 'body', 'html'],
            ADD_ATTR: ['src', 'alt', 'title', 'target', 'style', 'bgcolor', 'valign', 'align', 'cellpadding', 'cellspacing', 'border', 'width', 'height', 'class', 'id', 'font', 'color', 'background', 'hspace', 'vspace'],
            WHOLE_DOCUMENT: true,
            FORCE_BODY: true,
            ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|cid|data|xmpp):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
        };

        const sanitizedMain = DOMPurify.sanitize(mainContent, sanitizeConfig);
        const sanitizedThread = threadContent ? DOMPurify.sanitize(threadContent, sanitizeConfig) : null;

        const ccList = msg.cc ? escapeHtml(msg.cc) : '';
        const bccList = msg.bcc ? escapeHtml(msg.bcc) : '';

        let toEmail = msg.to_email ? escapeHtml(msg.to_email) : '';
        if (!toEmail) {
            const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
            if (msg.is_internal) {
                toEmail = activeTicket ? escapeHtml(activeTicket.customer_email || 'Customer') : 'Customer';
            } else {
                toEmail = escapeHtml(globalConfig.USER_EMAIL || 'Support Mailbox');
            }
        }

        messageCard.innerHTML = `
            <div class="message-header">
                <div class="msg-header-top">
                    <div class="msg-speaker-info">
                        <div class="sender-avatar ${msg.is_internal ? 'staff' : 'customer'}">${initials}</div>
                        <div>
                            <span class="badge ${roleBadgeClass}" style="font-size: 0.75rem;">
                                ${roleBadgeHtml}
                            </span>
                        </div>
                    </div>
                    <div class="msg-header-actions">
                        ${isReplyTarget ? '<span class="reply-target-badge" title="Your reply will thread onto and quote this email"><i class="fa fa-reply me-1"></i>Replying here</span>' : ''}
                        <span class="msg-time-badge"><i class="far fa-clock"></i> ${timestamp}</span>
                        ${canReplyToMsg ? `<button type="button" class="msg-reply-select-btn ${isReplyTarget ? 'is-selected' : ''}" title="${isReplyTarget ? 'Selected email for reply' : 'Reply to this email'}"><i class="fa fa-arrow-right"></i></button>` : ''}
                    </div>
                </div>
                <div class="msg-header-cols">
                    <div class="msg-header-col">
                        <span class="msg-header-label">From</span>
                        <span class="msg-header-val" title="${sender}">${sender}</span>
                    </div>
                    <div class="msg-header-col">
                        <span class="msg-header-label">To</span>
                        <span class="msg-header-val" title="${toEmail}">${toEmail}</span>
                    </div>
                    <div class="msg-header-col">
                        <span class="msg-header-label">CC ${bccList ? '(+BCC)' : ''}</span>
                        <span class="msg-header-val" title="${ccList || 'None'}${bccList ? ' | BCC: ' + bccList : ''}">${ccList || '<span style="opacity:0.4; font-weight:normal;">—</span>'}</span>
                    </div>
                </div>
            </div>
            <div class="message-body ${index === 0 ? 'visible' : ''}">
                <div class="email-iframe-container">
                    <iframe id="iframe-${msg.message_id || index}" sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox" scrolling="no"></iframe>
                </div>
                
                ${sanitizedThread ? `
                <div class="thread-toggle-container" style="padding: 0 16px;">
                    <button type="button" class="quoted-text-btn" onclick="event.stopPropagation(); const container = this.nextElementSibling; const isHiding = container.style.display === 'none'; container.style.display = isHiding ? 'block' : 'none'; this.innerHTML = isHiding ? '📋 Hide Quoted Thread ▲' : '📋 Show Quoted Thread ▼'; if (isHiding) { const ifr = container.querySelector('iframe'); ifr.contentWindow.postMessage('trigger-resize', '*'); }">📋 Show Quoted Thread ▼</button>
                    <div class="email-iframe-container" style="display: none; border-top: none; border-radius: 0 0 8px 8px; opacity: 0.9;">
                        <iframe id="iframe-thread-${msg.message_id || index}" sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox" scrolling="no"></iframe>
                    </div>
                </div>
                ` : ''}

                <div style="padding: 0 16px 16px;">
                    ${renderAttachments(msg.attachments, msg.message_id)}
                </div>
            </div>
        `;
// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Upgraded Email Chain UI with Avatars and Time-Gap Dividers - end

        const replySelectBtn = messageCard.querySelector('.msg-reply-select-btn');
        if (replySelectBtn) {
            replySelectBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                selectReplyTargetMessage(msgIdStr);
            });
        }

        messageCard.addEventListener('click', function (e) {
            toggleMessage(this, e);
        });

        container.appendChild(messageCard);

        const initIframe = (iframeId, content) => {
            const iframe = document.getElementById(iframeId);
            if (!iframe) return;

            const isDarkMode = document.body.classList.contains('dark-mode');
            const isHtml = /<[a-z][\s\S]*>/i.test(content);

            const bgColor = isDarkMode ? '#1a1a1a' : '#ffffff';
            const textColor = isDarkMode ? '#e2e8f0' : '#2d3748';

            const doc = iframe.contentWindow.document;
            doc.open();
            doc.write(`
                <!DOCTYPE html>
                <html>
                <head>
                    <base href="${window.location.origin}/" target="_blank">
                    <style>
                        :root { color-scheme: ${isDarkMode ? 'dark' : 'light'}; }
                        body { 
                            font-family: Calibri, 'Segoe UI', Arial, sans-serif; 
                            margin: 8px 12px; 
                            color: ${textColor};
                            background: ${bgColor};
                            word-wrap: break-word;
                            line-height: 1.4;
                            padding-bottom: 8px;
                            cursor: auto;
                            ${isHtml ? '' : 'white-space: pre-wrap; font-size: 14px;'}
                        }
                        img {
                            cursor: pointer;
                            max-width: 100%;
                        }
                        a {
                            cursor: pointer;
                        }
                        * { max-width: 100%; box-sizing: border-box; }
                        table { display: block; overflow-x: auto; border-collapse: collapse; width: 100% !important; height: auto !important; }
                        blockquote { border-left: 4px solid #cbd5e1; padding-left: 1rem; margin: 1rem 0; color: ${isDarkMode ? '#94a3b8' : '#64748b'}; font-style: italic; }
                    </style>
                </head>
                <body spellcheck="false">
                    <div class="email-content-wrapper">${content}</div>
                    <script>
                        function applyUniversalDarkMode() {
                            const isDark = ${isDarkMode};
                            if (!isDark) return;

                            const elements = document.querySelectorAll('.email-content-wrapper, .email-content-wrapper *');
                            elements.forEach(el => {
                                const style = window.getComputedStyle(el);
                                const bg = style.backgroundColor;
                                if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
                                    const rgb = bg.match(/\\d+/g);
                                    if (rgb && rgb.length >= 3) {
                                        const brightness = (parseInt(rgb[0]) * 299 + parseInt(rgb[1]) * 587 + parseInt(rgb[2]) * 114) / 1000;
                                        if (brightness > 200) {
                                            el.style.setProperty('background-color', 'transparent', 'important');
                                            el.style.setProperty('background-image', 'none', 'important');
                                        }
                                    }
                                }
                                const color = style.color;
                                if (color) {
                                    const rgb = color.match(/\\d+/g);
                                    if (rgb && rgb.length >= 3) {
                                        const brightness = (parseInt(rgb[0]) * 299 + parseInt(rgb[1]) * 587 + parseInt(rgb[2]) * 114) / 1000;
                                        if (brightness < 100) {
                                            el.style.setProperty('color', '${textColor}', 'important');
                                        }
                                    }
                                }
                            });
                        }

                        function sendSize() {
                            const height = document.body.scrollHeight;
                            window.parent.postMessage({
                                type: 'resize-iframe',
                                id: '${iframeId}',
                                height: height + 10
                            }, '*');
                        }

                        document.addEventListener('click', function(e) {
                            if (e.target.tagName === 'IMG') {
                                e.preventDefault();
                                e.stopPropagation();
                                window.open(e.target.src, '_blank');
                                return;
                            }
                            const link = e.target.closest('a');
                            if (link) {
                                link.target = '_blank';
                            }
                        });

                        window.onload = () => {
                            applyUniversalDarkMode();
                            sendSize();
                            setTimeout(sendSize, 500);
                        };

                        window.addEventListener('message', (e) => {
                            if (e.data === 'trigger-resize') sendSize();
                        });
                    <\/script>
                </body>
                </html>
            `);
            doc.close();
        };

        initIframe(`iframe-${msg.message_id || index}`, sanitizedMain);
        if (sanitizedThread) {
            initIframe(`iframe-thread-${msg.message_id || index}`, sanitizedThread);
        }

        if (msg.attachments) {
            try {
                const attList = typeof msg.attachments === 'string' ? JSON.parse(msg.attachments) : msg.attachments;
                attList.forEach((att, idx) => {
                    const uniqueId = `att-${msg.message_id}-${idx}`;
                    const btn = messageCard.querySelector(`#${uniqueId}`);
                    if (btn) {
                        btn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            downloadAttachment(att.id, msg.message_id, att.name);
                        });
                    }
                });
            } catch (e) { }
        }
    });
    updateReplyTargetComposerUi();
}

window.addEventListener('message', function (event) {
    if (event.data.type === 'resize-iframe') {
        const iframe = document.getElementById(event.data.id);
        if (iframe) {
            iframe.style.height = (event.data.height) + 'px';
            iframe.setAttribute('scrolling', 'no');
        }
    } else if (event.data.type === 'toggle-message') {
        const iframe = document.getElementById(event.data.id);
        if (iframe) {
            const card = iframe.closest('.message-card');
            if (card) toggleMessage(card, { target: iframe });
        }
    }
});

function handlePreviewClick(btn) {
    const attId = btn.getAttribute('data-att-id');
    const msgId = btn.getAttribute('data-msg-id');
    const filename = btn.getAttribute('data-filename') || '';
    let type = btn.getAttribute('data-type') || '';
    if (!type || type === 'application/octet-stream') {
        const ext = filename.split('.').pop().toLowerCase();
        const mimeMap = {
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            bmp: 'image/bmp',
            svg: 'image/svg+xml',
            pdf: 'application/pdf'
        };
        if (mimeMap[ext]) type = mimeMap[ext];
    }
    previewAttachment(attId, msgId, filename, type);
}

async function previewAttachment(attachmentId, messageId, filename, contentType) {
    const previewModal = document.getElementById('previewModal');
    const previewTitle = document.getElementById('previewTitle');
    const previewBody = document.getElementById('previewBody');
    const btnDownloadPreview = document.getElementById('btnDownloadPreview');

    previewTitle.textContent = filename;
    previewBody.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; width: 100%;">
            <div style="width: 40px; height: 40px; border: 4px solid #f3f3f3; border-top: 4px solid #667eea; border-radius: 50%; animation: spin 1s linear infinite;"></div>
            <p style="margin-top: 1rem; color: var(--text-secondary);">Preparing preview...</p>
        </div>
    `;

    if (!document.getElementById('spinStyle')) {
        const style = document.createElement('style');
        style.id = 'spinStyle';
        style.innerHTML = "@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }";
        document.head.appendChild(style);
    }

    previewModal.style.display = 'flex';
    previewModal.classList.add('active');

    const viewUrl = `/api/view_attachment?message_id=${encodeURIComponent(messageId)}&attachment_id=${encodeURIComponent(attachmentId)}&filename=${encodeURIComponent(filename)}&content_type=${encodeURIComponent(contentType || '')}`;

    btnDownloadPreview.onclick = (e) => {
        e.stopPropagation();
        downloadAttachment(attachmentId, messageId, filename);
    };

    setTimeout(() => {
        const isImage = (contentType && contentType.startsWith('image/')) || 
                        /\.(jpg|jpeg|png|gif|webp|bmp|svg|ico)$/i.test(filename || '');
        const isPDF = contentType === 'application/pdf' || (filename && filename.toLowerCase().endsWith('.pdf'));

        if (isImage) {
            previewBody.innerHTML = `
                <div style="display: flex; justify-content: center; align-items: center; min-height: 240px; width: 100%;">
                    <img src="${viewUrl}" alt="${escapeHtml(filename)}" style="max-width: 100%; max-height: 75vh; object-fit: contain; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,0.15);" onerror="this.parentElement.innerHTML='<div style=\\'padding:2rem;color:red;\\'>❌ Failed to load image preview.</div>'">
                </div>
            `;
        } else if (isPDF) {
            previewBody.innerHTML = `<iframe src="${viewUrl}" style="border:none; width:100%; height:100%;" title="PDF Preview"></iframe>`;
        } else {
            previewBody.innerHTML = '<div style="padding: 2rem; color: var(--text-primary);">Preview not available for this file type.</div>';
        }
    }, 50);
}

function closePreview() {
    const modal = document.getElementById('previewModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
    const body = document.getElementById('previewBody');
    if (body) body.innerHTML = '';
}

async function downloadAttachment(attachmentId, messageId, filename) {
    const url = `/api/download_attachment?attachment_id=${encodeURIComponent(attachmentId)}&message_id=${encodeURIComponent(messageId)}&attachment_name=${encodeURIComponent(filename)}`;

    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error('Download failed');

        const blob = await response.blob();
        const objectUrl = window.URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = objectUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();

        window.URL.revokeObjectURL(objectUrl);
        document.body.removeChild(a);
    } catch (error) {
        console.error('Error downloading attachment:', error);
        alert('Failed to download attachment. Please try again.');
    }
}

function closeModal() {
    try {
        console.log('Closing ticket modal...');
        cancelRunningTitleEdit();
        stopLiveTimerCountdown();
        closeTimerActionMenu();
        if (currentTicketIdStr && socket && socket.connected) {
            socket.emit('unlock_ticket', { ticket_id: currentTicketIdStr });
        }

        if (typeof tagInputs === 'object' && tagInputs) {
            Object.values(tagInputs).forEach(t => t && typeof t.setValues === 'function' && t.setValues([]));
        }
        closeDomainSafetyModal();

        const modal = document.getElementById('ticketModal');
        if (modal) modal.classList.remove('active');
        document.body.classList.remove('modal-open');
        closeDevOpsCreateDrawer();
        clearEmailPendingAttachments();
        resetInlineUploadsForTicket();
        hideEditorImageToolbar();
        if (replyEditor) {
            replyEditor.commands.setContent('');
        }
        pendingReplyDraftHtml = null;
        pendingReplyEditable = true;
        selectedReplyMessageId = null;
        defaultReplyMessageId = null;
        currentTicketRow = null;
        currentTicketIdStr = null;
    } catch (error) {
        console.error('Error in closeModal:', error);
        const modal = document.getElementById('ticketModal');
        if (modal) modal.classList.remove('active');
    }
}

function showToast(message, isError = false) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('error');
    if (isError) {
        toast.classList.add('error');
    }
    toast.classList.add('show');

    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

async function changeAssignment() {
    if (!currentTicketRow || !currentTicketIdStr) return;

    const newAssignee = document.getElementById('modal-assignment').value;
    const assignedInput = document.getElementById('modal-assigned-input');
    const currentVal = assignedInput ? (assignedInput.dataset.activeUser || assignedInput.value.trim()) : '';
    const normCurrent = (!currentVal || currentVal.toLowerCase() === 'unassigned') ? 'unassigned' : currentVal.toLowerCase();
    const normNew = (!newAssignee || newAssignee.toLowerCase() === 'unassigned') ? 'unassigned' : newAssignee.toLowerCase();

    if (normCurrent === normNew) {
        return;
    }

    try {
        const response = await fetch('/api/take_ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                row_number: currentTicketRow,
                assigned_to: newAssignee
            })
        });

        const result = await response.json();
        if (result.success) {
            showToast(`Ticket assigned to ${newAssignee}`, false);
            loadTickets();
        } else {
            showToast(result.error || 'Failed to change assignment', true);
        }
    } catch (error) {
        console.error('Error changing assignment:', error);
        showToast('Network error while assigning', true);
    }
}

async function takeTicket() {
    if (!currentTicketIdStr) return;

    const assignedInput = document.getElementById('modal-assigned-input');
    const currentVal = assignedInput ? (assignedInput.dataset.activeUser || assignedInput.value.trim()) : '';
    if (currentVal && typeof currentUsername !== 'undefined' && currentUsername && currentVal.toLowerCase() === currentUsername.toLowerCase()) {
        showToast('Ticket is already assigned to you', false);
        return;
    }

    try {
        const response = await fetch('/api/take_ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                row_number: currentTicketRow
            })
        });

        const result = await response.json();
        if (result.success) {
            showToast('Ticket assigned to you!', false);
            const assignmentSelect = document.getElementById('modal-assignment');
            if (assignmentSelect) {
                assignmentSelect.value = result.assigned_to;
            }
            const assignedInput = document.getElementById('modal-assigned-input');
            if (assignedInput) {
                assignedInput.value = result.assigned_to;
                assignedInput.dataset.activeUser = result.assigned_to;
            }
            loadTickets();
        } else {
            showToast(result.error || 'Failed to take ticket', true);
        }
    } catch (error) {
        console.error('Error taking ticket:', error);
        showToast('Network error while taking ticket', true);
    }
}

// ==========================================================================
// Combobox Typeahead & Quick Add Implementation
// ==========================================================================
let assignableUsersList = [];

async function loadAssignableUsers() {
    try {
        const resp = await fetch('/api/users/assignable');
        const data = await resp.json();
        if (data && data.users) {
            assignableUsersList = data.users;
            updateAssignmentFilterDropdown();
        }
    } catch (e) {
        console.error('Error loading assignable users:', e);
    }
}

function updateAssignmentFilterDropdown() {
    const filterSelect = document.getElementById('assignmentFilter');
    if (!filterSelect) return;
    const currentVal = filterSelect.value;
    let html = '<option value="">All Assignments</option><option value="Unassigned">Unassigned</option>';
    assignableUsersList.forEach(u => {
        html += `<option value="${escapeHtml(u.username)}">${escapeHtml(u.username)}</option>`;
    });
    filterSelect.innerHTML = html;
    filterSelect.value = currentVal;
}

let comboboxBlurTimeout = {};

function showComboboxDropdown(field) {
    const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
    const dropdown = document.getElementById(field === 'assigned_to' ? 'assignedToDropdown' : 'coworkerDropdown');
    if (!input || !dropdown) return;

    if (comboboxBlurTimeout[field]) {
        clearTimeout(comboboxBlurTimeout[field]);
        comboboxBlurTimeout[field] = null;
    }

    // Fallback: Populate assignableUsersList from server-rendered options if empty
    if (!assignableUsersList || assignableUsersList.length === 0) {
        const legacy = document.getElementById('modal-assignment');
        if (legacy && legacy.options && legacy.options.length > 0) {
            assignableUsersList = Array.from(legacy.options)
                .filter(opt => opt.value && opt.value !== 'Unassigned')
                .map(opt => ({ id: opt.value, username: opt.value, role: 'staff' }));
        }
        if (typeof loadAssignableUsers === 'function') {
            loadAssignableUsers();
        }
    }

    input.select();
    renderComboboxDropdown(field, '');
}

function handleComboboxBlur(field) {
    if (comboboxBlurTimeout[field]) {
        clearTimeout(comboboxBlurTimeout[field]);
    }
    comboboxBlurTimeout[field] = setTimeout(() => {
        const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
        const dropdown = document.getElementById(field === 'assigned_to' ? 'assignedToDropdown' : 'coworkerDropdown');
        if (!input) return;

        // Revert back to the actual assigned employee or empty if unassigned
        const active = input.dataset.activeUser || '';
        input.value = active;

        if (dropdown) dropdown.style.display = 'none';
        comboboxBlurTimeout[field] = null;
    }, 250);
}

function filterComboboxUsers(field) {
    const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
    if (!input) return;
    renderComboboxDropdown(field, input.value.trim());
}

function renderComboboxDropdown(field, query) {
    const dropdown = document.getElementById(field === 'assigned_to' ? 'assignedToDropdown' : 'coworkerDropdown');
    if (!dropdown) return;

    // Ensure assignable users are populated
    if (!assignableUsersList || assignableUsersList.length === 0) {
        const legacy = document.getElementById('modal-assignment');
        if (legacy && legacy.options && legacy.options.length > 0) {
            assignableUsersList = Array.from(legacy.options)
                .filter(opt => opt.value && opt.value !== 'Unassigned')
                .map(opt => ({ id: opt.value, username: opt.value, role: 'staff' }));
        }
    }

    const lowerQuery = (query || '').toLowerCase();
    const matches = assignableUsersList.filter(u => u.username && u.username.toLowerCase().includes(lowerQuery));

    matches.sort((a, b) => {
        const countA = getActiveTicketCount(a.username, field);
        const countB = getActiveTicketCount(b.username, field);
        if (countB !== countA) {
            return countB - countA;
        }
        return a.username.localeCompare(b.username);
    });

    let html = '';
    if (field === 'co_worker') {
        html += `
            <div class="combobox-item" onmousedown="event.preventDefault(); selectComboboxUser('${field}', '');" onclick="selectComboboxUser('${field}', '');">
                <span><i class="fa fa-ban me-2 text-muted"></i> <em>None (Remove)</em></span>
            </div>
        `;
    } else if (field === 'assigned_to') {
        html += `
            <div class="combobox-item" onmousedown="event.preventDefault(); selectComboboxUser('${field}', 'Unassigned');" onclick="selectComboboxUser('${field}', 'Unassigned');">
                <span><i class="fa fa-user-slash me-2 text-muted"></i> <em>Unassigned</em></span>
            </div>
        `;
    }

    if (matches.length > 0) {
        matches.forEach(u => {
            const count = getActiveTicketCount(u.username, field);
            const ticketBadge = count > 0
                ? `<span class="badge bg-primary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px;" title="${count} active ticket${count === 1 ? '' : 's'}">${count} active</span>`
                : `<span class="badge bg-secondary" style="font-size:0.68rem; padding: 2px 6px; border-radius: 10px; opacity: 0.75;" title="0 active tickets">0 active</span>`;
            const iconClass = field === 'co_worker' ? 'fa fa-user-friends' : 'fa fa-user';
            html += `
                <div class="combobox-item" onmousedown="event.preventDefault(); selectComboboxUser('${field}', '${escapeHtml(u.username)}');" onclick="selectComboboxUser('${field}', '${escapeHtml(u.username)}');">
                    <span><i class="${iconClass} me-2 text-primary"></i> <strong>${escapeHtml(u.username)}</strong></span>
                    ${ticketBadge}
                </div>
            `;
        });

        // If user typed a query that is not an exact match, offer Add Employee as well
        const exactMatch = matches.some(u => u.username.toLowerCase() === lowerQuery);
        if (query && query.trim().length > 0 && !exactMatch) {
            html += `
                <div class="combobox-item" style="border-top: 1px dashed var(--border-color); background: rgba(59, 130, 246, 0.06);" onmousedown="event.preventDefault(); triggerQuickAddFromCombobox('${field}');" onclick="triggerQuickAddFromCombobox('${field}');">
                    <span style="color: var(--primary); font-weight: 600;"><i class="fa fa-user-plus me-2"></i> Add Employee "${escapeHtml(query)}"</span>
                </div>
            `;
        }
    } else {
        html += `
            <div class="combobox-zero-state p-3 text-center">
                <div class="zero-msg small text-muted mb-2"><i class="fa fa-search me-1"></i> No employee found matching "<strong>${escapeHtml(query || '')}</strong>"</div>
                <button type="button" class="btn btn-primary btn-sm w-100 d-inline-flex align-items-center justify-content-center gap-2" style="font-weight: 600; padding: 7px 12px; border-radius: 6px; cursor: pointer;" onmousedown="event.preventDefault(); triggerQuickAddFromCombobox('${field}');" onclick="triggerQuickAddFromCombobox('${field}');">
                    <i class="fa fa-user-plus"></i> Add Employee
                </button>
            </div>
        `;
    }

    dropdown.innerHTML = html;
    dropdown.style.display = 'block';
}

function triggerQuickAddFromCombobox(field) {
    const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
    const query = input ? input.value.trim() : '';
    openQuickAddModal(field, query);
}

function handleComboboxKeydown(e, field) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
        const query = input ? input.value.trim() : '';
        if (!query) return;

        const exact = assignableUsersList.find(u => u.username.toLowerCase() === query.toLowerCase());
        if (exact) {
            selectComboboxUser(field, exact.username);
        } else {
            triggerQuickAddFromCombobox(field);
        }
    } else if (e.key === 'Escape') {
        const dropdown = document.getElementById(field === 'assigned_to' ? 'assignedToDropdown' : 'coworkerDropdown');
        if (dropdown) dropdown.style.display = 'none';
    }
}

function selectComboboxUser(field, username) {
    if (comboboxBlurTimeout[field]) {
        clearTimeout(comboboxBlurTimeout[field]);
        comboboxBlurTimeout[field] = null;
    }

    const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
    const dropdown = document.getElementById(field === 'assigned_to' ? 'assignedToDropdown' : 'coworkerDropdown');

    const currentVal = input ? (input.dataset.activeUser || '') : '';
    const normCurrent = (!currentVal || currentVal.toLowerCase() === 'unassigned') ? 'unassigned' : currentVal.toLowerCase();
    const normNew = (!username || username.toLowerCase() === 'unassigned') ? 'unassigned' : username.toLowerCase();

    const assignedVal = (username === 'Unassigned') ? '' : username;
    if (input) {
        input.value = assignedVal;
        input.dataset.activeUser = assignedVal;
    }
    if (dropdown) dropdown.style.display = 'none';

    // If there is no change, do not trigger API call
    if (normCurrent === normNew) {
        return;
    }

    saveTicketAssignment(field, username);
}

function clearCombobox(field) {
    if (comboboxBlurTimeout[field]) {
        clearTimeout(comboboxBlurTimeout[field]);
        comboboxBlurTimeout[field] = null;
    }

    const input = document.getElementById(field === 'assigned_to' ? 'modal-assigned-input' : 'modal-coworker-input');
    const currentVal = input ? (input.dataset.activeUser || input.value.trim()) : '';

    if (field === 'assigned_to') {
        // Only trigger API call if previously assigned to an actual person
        if (!currentVal || currentVal.toLowerCase() === 'unassigned') {
            if (input) {
                input.value = '';
                input.dataset.activeUser = '';
            }
            return;
        }
        selectComboboxUser('assigned_to', 'Unassigned');
    } else if (field === 'co_worker') {
        // Only trigger API call if a co-worker was previously set
        if (!currentVal) {
            if (input) {
                input.value = '';
                input.dataset.activeUser = '';
            }
            return;
        }
        selectComboboxUser('co_worker', '');
    }
}

async function saveTicketAssignment(field, value) {
    if (currentTicketRow === null || currentTicketRow === undefined || !currentTicketIdStr) return;

    const payload = {
        ticket_id: currentTicketIdStr,
        row_number: currentTicketRow
    };
    payload[field] = value;

    let res = null;
    try {
        const resp = await fetch('/api/take_ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!resp.ok) {
            let errorText = 'Failed to update assignment';
            try {
                const errJson = await resp.json();
                errorText = errJson.error || errorText;
            } catch (_) {}
            showToast(errorText, true);
            return;
        }

        res = await resp.json();
    } catch (netErr) {
        console.error('Network error during /api/take_ticket:', netErr);
        showToast('Network error while saving assignment', true);
        return;
    }

    if (res && res.success) {
        const label = field === 'assigned_to' ? 'Assignee' : (field === 'co_worker' ? 'Co-Worker' : 'Due In');
        showToast(`${label} updated`, false);

        try {
            if (field === 'assigned_to') {
                const assignedInput = document.getElementById('modal-assigned-input');
                const legacySelect = document.getElementById('modal-assignment');
                const displayVal = (value && value !== 'Unassigned') ? value : '';
                if (assignedInput) {
                    assignedInput.value = displayVal;
                    assignedInput.dataset.activeUser = displayVal;
                }
                if (legacySelect) legacySelect.value = value || 'Unassigned';
            } else if (field === 'co_worker') {
                const coworkerInput = document.getElementById('modal-coworker-input');
                const infoCoworker = document.getElementById('modal-info-coworker');
                if (coworkerInput) {
                    coworkerInput.value = value || '';
                    coworkerInput.dataset.activeUser = value || '';
                }
                if (infoCoworker) infoCoworker.textContent = value || 'None';
            } else if (field === 'co_worker_time_limit') {
                const infoTimeLimit = document.getElementById('modal-info-timelimit');
                if (infoTimeLimit) {
                    const isValValid = value && value !== 'null' && value !== 'None';
                    infoTimeLimit.textContent = isValValid ? formatTimeFirstAmPm(new Date(value)) : 'None';
                }
                updateTimeLimitControls(value);
            }
            loadTickets();
        } catch (domErr) {
            console.error('Error updating UI state after assignment:', domErr);
        }
    } else if (res) {
        showToast(res.error || 'Failed to update assignment', true);
    }
}

function updateModalRunningTitle(title, rawSubject) {
    const textEl = document.getElementById('modalRunningTitleText');
    const badgeEl = document.getElementById('modalRunningTitleBadge');
    const btnAdd = document.getElementById('btnAddRunningTitle');
    const btnEdit = document.getElementById('btnEditRunningTitle');
    const btnClear = document.getElementById('btnClearRunningTitle');
    const infoEl = document.getElementById('modal-info-running-title');
    const displayMode = document.getElementById('runningTitleDisplayMode');
    const editMode = document.getElementById('runningTitleEditMode');
    const secSubjectWrapper = document.getElementById('modalSecondarySubject');
    const rawSubjectText = document.getElementById('modalRawSubjectText');

    if (displayMode) displayMode.style.display = 'inline-flex';
    if (editMode) editMode.style.display = 'none';

    if (!rawSubject) {
        const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        rawSubject = activeTicket ? activeTicket.subject : '';
    }

    const hasTitle = Boolean(title && String(title).trim());
    const displayTitle = hasTitle ? String(title).trim() : '';

    if (textEl) textEl.textContent = displayTitle;

    // Primary modal heading always displays the email subject
    updateModalSubjectAutoScroll(rawSubject || 'No Subject');
    if (secSubjectWrapper) secSubjectWrapper.style.display = 'none';
    if (rawSubjectText) rawSubjectText.textContent = '';

    if (badgeEl) badgeEl.style.display = hasTitle ? 'inline-flex' : 'none';
    if (btnAdd) btnAdd.style.display = hasTitle ? 'none' : 'inline-flex';
    if (btnEdit) btnEdit.style.display = hasTitle ? 'inline-flex' : 'none';
    if (btnClear) btnClear.style.display = hasTitle ? 'inline-flex' : 'none';
    if (infoEl) infoEl.textContent = hasTitle ? displayTitle : 'None';
}

function startRunningTitleEdit() {
    if (isTicketLocked) return;
    const displayMode = document.getElementById('runningTitleDisplayMode');
    const editMode = document.getElementById('runningTitleEditMode');
    const input = document.getElementById('modalRunningTitleInput');

    if (displayMode) displayMode.style.display = 'none';
    if (editMode) editMode.style.display = 'inline-flex';

    if (input) {
        const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        input.value = (activeTicket && activeTicket.running_title) ? activeTicket.running_title : '';
        input.focus();
        input.select();
    }
}

function cancelRunningTitleEdit() {
    const displayMode = document.getElementById('runningTitleDisplayMode');
    const editMode = document.getElementById('runningTitleEditMode');
    if (displayMode) displayMode.style.display = 'inline-flex';
    if (editMode) editMode.style.display = 'none';
}

function handleRunningTitleKeydown(event) {
    if (event.key === 'Enter') {
        event.preventDefault();
        saveRunningTitle();
    } else if (event.key === 'Escape') {
        event.preventDefault();
        cancelRunningTitleEdit();
    }
}

async function saveRunningTitle() {
    if (isTicketLocked || !currentTicketIdStr || currentTicketRow === null) return;
    const input = document.getElementById('modalRunningTitleInput');
    if (!input) return;

    const newTitle = input.value.trim();

    try {
        const resp = await fetch('/api/update_running_title', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                row_number: currentTicketRow,
                running_title: newTitle || null
            })
        });

        if (!resp.ok) {
            let errorText = 'Failed to save running title';
            try {
                const errJson = await resp.json();
                errorText = errJson.error || errorText;
            } catch (_) {}
            showToast(errorText, true);
            return;
        }

        const data = await resp.json();
        const savedTitle = data.running_title;

        const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        if (activeTicket) {
            activeTicket.running_title = savedTitle;
        }

        updateModalRunningTitle(savedTitle);
        showToast(savedTitle ? 'Running Title updated' : 'Running Title removed', false);
        displayTickets();
    } catch (err) {
        console.error('Error saving running title:', err);
        showToast('Network error while saving running title', true);
    }
}

async function clearRunningTitle() {
    if (isTicketLocked || !currentTicketIdStr || currentTicketRow === null) return;
    if (!confirm('Are you sure you want to remove the running title from this ticket?')) return;

    try {
        const resp = await fetch('/api/update_running_title', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                row_number: currentTicketRow,
                running_title: null
            })
        });

        if (!resp.ok) {
            showToast('Failed to remove running title', true);
            return;
        }

        const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
        if (activeTicket) {
            activeTicket.running_title = null;
        }

        updateModalRunningTitle(null);
        showToast('Running Title removed', false);
        displayTickets();
    } catch (err) {
        console.error('Error removing running title:', err);
        showToast('Network error while removing running title', true);
    }
}

let timeLimitPickerInstance = null;

function initTimeLimitPicker() {
    const input = document.getElementById('modal-coworker-timelimit');
    if (!input || typeof flatpickr === 'undefined') return;

    if (timeLimitPickerInstance) {
        timeLimitPickerInstance.destroy();
    }

    timeLimitPickerInstance = flatpickr(input, {
        enableTime: true,
        dateFormat: "h:i K, d-m-Y",
        time_24hr: false,
        minDate: "today",
        clickOpens: false,
        appendTo: document.body,
        onReady: function(selectedDates, dateStr, instance) {
            const container = document.createElement('div');
            container.className = 'flatpickr-presets-bar';
            container.innerHTML = `
                <div class="flatpickr-presets-title"><i class="fa fa-bolt me-1"></i> Quick Presets</div>
                <div class="flatpickr-presets-chips">
                    <button type="button" class="fp-preset-btn" data-hours="1">+1h</button>
                    <button type="button" class="fp-preset-btn" data-hours="2">+2h</button>
                    <button type="button" class="fp-preset-btn" data-hours="4">+4h</button>
                    <button type="button" class="fp-preset-btn" data-hours="8">+8h</button>
                    <button type="button" class="fp-preset-btn" data-hours="24">+24h</button>
                    <button type="button" class="fp-preset-btn" data-hours="48">+48h</button>
                </div>
            `;
            instance.calendarContainer.prepend(container);

            container.querySelectorAll('.fp-preset-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const hours = parseInt(btn.dataset.hours, 10);
                    const target = new Date(Date.now() + hours * 3600 * 1000);
                    instance.setDate(target, true);
                    instance.close();
                });
            });
        },
        onChange: function(selectedDates, dateStr, instance) {
            if (selectedDates.length > 0) {
                const selectedIso = selectedDates[0].toISOString();
                saveTicketAssignment('co_worker_time_limit', selectedIso);
            }
        }
    });
}

let liveTimerInterval = null;
let activeTimerDeadlineMs = null;
let isTimerPaused = false;
let pausedRemainingMs = 0;

function formatLiveCountdown(diffMs) {
    const isNegative = diffMs < 0;
    const absMs = Math.abs(diffMs);
    const totalSeconds = Math.floor(absMs / 1000);

    const months  = Math.floor(totalSeconds / (30 * 24 * 3600));
    const days    = Math.floor((totalSeconds % (30 * 24 * 3600)) / (24 * 3600));
    const hours   = Math.floor((totalSeconds % (24 * 3600)) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const pad = (n) => String(n).padStart(2, '0');

    // Build a human-readable cascade — only show units that are non-zero
    // (always show at least minutes + seconds)
    let parts = [];
    if (months  > 0) parts.push(`${months}mo`);
    if (days    > 0) parts.push(`${days}d`);
    if (hours   > 0) parts.push(`${hours}h`);
    if (minutes > 0 || months > 0 || days > 0 || hours > 0) parts.push(`${pad(minutes)}m`);
    parts.push(`${pad(seconds)}s`);

    const label = parts.join(' ');

    if (isNegative) {
        return `Overdue (-${label})`;
    }
    return `${label} left`;
}

function tickLiveTimer() {
    const input = document.getElementById('modal-coworker-timelimit');
    if (!input || !activeTimerDeadlineMs) {
        stopLiveTimerCountdown();
        return;
    }

    if (isTimerPaused) {
        input.value = `Paused: ${formatLiveCountdown(pausedRemainingMs)}`;
        input.className = 'modal-action-select combobox-input timelimit-unified-input timer-paused';
        return;
    }

    const now = Date.now();
    const diffMs = activeTimerDeadlineMs - now;

    input.value = formatLiveCountdown(diffMs);

    if (diffMs <= 0) {
        input.className = 'modal-action-select combobox-input timelimit-unified-input timer-overdue';
    } else {
        input.className = 'modal-action-select combobox-input timelimit-unified-input timer-running';
    }
}

function startLiveTimerCountdown(deadlineIso) {
    stopLiveTimerCountdown();
    if (!deadlineIso) return;

    const deadline = new Date(deadlineIso);
    if (isNaN(deadline.getTime())) return;

    activeTimerDeadlineMs = deadline.getTime();
    isTimerPaused = false;
    pausedRemainingMs = 0;

    updatePausePlayMenuBtn();
    tickLiveTimer();
    liveTimerInterval = setInterval(tickLiveTimer, 1000);
}

function stopLiveTimerCountdown() {
    if (liveTimerInterval) {
        clearInterval(liveTimerInterval);
        liveTimerInterval = null;
    }
    activeTimerDeadlineMs = null;
    isTimerPaused = false;
    pausedRemainingMs = 0;

    const input = document.getElementById('modal-coworker-timelimit');
    if (input) {
        input.className = 'modal-action-select combobox-input timelimit-unified-input';
    }
    closeTimerActionMenu();
}

function toggleTimerActionMenu(forceState = null) {
    const menu = document.getElementById('timerActionMenu');
    if (!menu) return;
    const isVisible = menu.style.display === 'block';
    const newState = forceState !== null ? forceState : !isVisible;
    menu.style.display = newState ? 'block' : 'none';
}

function closeTimerActionMenu() {
    const menu = document.getElementById('timerActionMenu');
    if (menu) menu.style.display = 'none';
}

document.addEventListener('click', (e) => {
    const wrapper = document.getElementById('timeLimitComboboxWrapper');
    if (wrapper && !wrapper.contains(e.target)) {
        closeTimerActionMenu();
    }
});

function handleTimeLimitWidgetClick(e) {
    const input = document.getElementById('modal-coworker-timelimit');
    if (!input) return;

    // If an active deadline is running or paused, toggle the audio player control menu
    if (activeTimerDeadlineMs || (input.dataset.activeDeadline && input.dataset.activeDeadline !== '')) {
        e.preventDefault();
        e.stopPropagation();
        if (timeLimitPickerInstance) timeLimitPickerInstance.close();
        toggleTimerActionMenu();
        return;
    }

    // Unset / stopped: open presets and calendar picker
    closeTimerActionMenu();
    if (timeLimitPickerInstance) {
        timeLimitPickerInstance.open();
    }
}

function updatePausePlayMenuBtn() {
    const icon = document.getElementById('timerPausePlayIcon');
    const text = document.getElementById('timerPausePlayText');
    if (!icon || !text) return;

    if (isTimerPaused) {
        icon.className = 'fa fa-play';
        text.textContent = 'Play';
    } else {
        icon.className = 'fa fa-pause';
        text.textContent = 'Pause';
    }
}

async function togglePauseTimer() {
    if (!activeTimerDeadlineMs) return;

    if (!isTimerPaused) {
        isTimerPaused = true;
        pausedRemainingMs = Math.max(0, activeTimerDeadlineMs - Date.now());
        updatePausePlayMenuBtn();
        tickLiveTimer();
        showToast('Timer paused', false);
    } else {
        isTimerPaused = false;
        activeTimerDeadlineMs = Date.now() + pausedRemainingMs;
        updatePausePlayMenuBtn();
        tickLiveTimer();

        const newDeadlineIso = new Date(activeTimerDeadlineMs).toISOString();
        const input = document.getElementById('modal-coworker-timelimit');
        if (input) input.dataset.activeDeadline = newDeadlineIso;
        const deadlineTextEl = document.getElementById('timerMenuDeadlineText');
        if (deadlineTextEl) deadlineTextEl.textContent = formatTimeFirstAmPm(new Date(activeTimerDeadlineMs));

        await saveTicketAssignment('co_worker_time_limit', newDeadlineIso);
        showToast('Timer resumed', false);
    }
    closeTimerActionMenu();
}

async function stopTimerFromMenu() {
    closeTimerActionMenu();
    await clearTimeLimit();
    showToast('Timer stopped', false);
}

function resetTimerFromMenu() {
    closeTimerActionMenu();
    clearTimeLimit();
    if (timeLimitPickerInstance) {
        timeLimitPickerInstance.clear(false);
        setTimeout(() => {
            timeLimitPickerInstance.open();
        }, 60);
    }
}

function clearTimeLimit() {
    stopLiveTimerCountdown();
    const input = document.getElementById('modal-coworker-timelimit');
    const currentVal = input ? (input.dataset.activeDeadline || input.value.trim()) : '';
    if (!currentVal) {
        // No time limit was set, skip API call
        return Promise.resolve();
    }
    if (timeLimitPickerInstance) {
        timeLimitPickerInstance.clear(false);
    }
    if (input) {
        input.value = '';
        input.dataset.activeDeadline = '';
        input.title = "Click to set due in";
        input.className = 'modal-action-select combobox-input timelimit-unified-input';
    }
    const deadlineTextEl = document.getElementById('timerMenuDeadlineText');
    if (deadlineTextEl) deadlineTextEl.textContent = '--';

    return saveTicketAssignment('co_worker_time_limit', null);
}

function updateTimeLimitControls(isoString) {
    const input = document.getElementById('modal-coworker-timelimit');
    if (!input) return;

    if (!timeLimitPickerInstance) {
        initTimeLimitPicker();
    }

    if (!isoString || isoString === 'null' || isoString === 'None') {
        stopLiveTimerCountdown();
        if (timeLimitPickerInstance) timeLimitPickerInstance.clear(false);
        input.value = '';
        input.dataset.activeDeadline = '';
        input.title = "Click to set due in";
        input.className = 'modal-action-select combobox-input timelimit-unified-input';
        const deadlineTextEl = document.getElementById('timerMenuDeadlineText');
        if (deadlineTextEl) deadlineTextEl.textContent = '--';
        return;
    }

    const deadline = new Date(isoString);
    if (isNaN(deadline.getTime())) {
        stopLiveTimerCountdown();
        if (timeLimitPickerInstance) timeLimitPickerInstance.clear(false);
        input.value = '';
        input.dataset.activeDeadline = '';
        input.title = "Click to set due in";
        input.className = 'modal-action-select combobox-input timelimit-unified-input';
        const deadlineTextEl = document.getElementById('timerMenuDeadlineText');
        if (deadlineTextEl) deadlineTextEl.textContent = '--';
        return;
    }

    input.dataset.activeDeadline = isoString;
    const formattedDeadline = formatTimeFirstAmPm(deadline);
    input.title = `Active Timer (Due In: ${formattedDeadline}) - Click for controls`;
    const deadlineTextEl = document.getElementById('timerMenuDeadlineText');
    if (deadlineTextEl) deadlineTextEl.textContent = formattedDeadline;

    if (timeLimitPickerInstance) {
        timeLimitPickerInstance.setDate(deadline, false);
    }

    // Start real-time live countdown!
    startLiveTimerCountdown(isoString);
}

function parseNamesFromQuery(query) {
    if (!query) return { first: '', last: '' };
    let str = query.includes('@') ? query.split('@')[0] : query;
    let clean = str.replace(/[._\-]+/g, ' ').trim();
    if (!clean) return { first: '', last: '' };

    const parts = clean.split(/\s+/).filter(Boolean);
    const capitalize = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '';

    if (parts.length === 1) {
        return { first: capitalize(parts[0]), last: '' };
    } else {
        const first = capitalize(parts[0]);
        const last = parts.slice(1).map(capitalize).join(' ');
        return { first, last };
    }
}

function openQuickAddModal(targetField, prefillQuery) {
    const modal = document.getElementById('quickAddModal');
    const targetInput = document.getElementById('quickAddTargetField');
    const firstInput = document.getElementById('quickAddFirstName');
    const lastInput = document.getElementById('quickAddLastName');
    const roleStaff = document.getElementById('roleStaff');

    if (targetInput) targetInput.value = targetField || 'assigned_to';
    if (roleStaff) roleStaff.checked = true;

    if (!prefillQuery) {
        let activeInput = null;
        if (targetField === 'assigned_to') activeInput = document.getElementById('modal-assigned-input');
        else if (targetField === 'co_worker') activeInput = document.getElementById('modal-coworker-input');
        else if (targetField === 'assigned') activeInput = document.getElementById('filter-assigned-input');
        else if (targetField === 'coworker') activeInput = document.getElementById('filter-coworker-input');
        if (activeInput) prefillQuery = activeInput.value.trim();
    }

    const { first, last } = parseNamesFromQuery(prefillQuery);
    if (firstInput) firstInput.value = first;
    if (lastInput) lastInput.value = last;

    updateQuickAddPreview();

    ['assignedToDropdown', 'coworkerDropdown', 'filterAssignedDropdown', 'filterCoworkerDropdown', 'filterCustomerDropdown'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });

    if (modal) {
        modal.classList.add('active');
        modal.style.display = 'flex';
        setTimeout(() => {
            if (first && !last && lastInput) {
                lastInput.focus();
            } else if (firstInput) {
                firstInput.focus();
            }
        }, 80);
    }
}

function closeQuickAddModal() {
    const modal = document.getElementById('quickAddModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
}

function updateQuickAddPreview() {
    const firstInput = document.getElementById('quickAddFirstName');
    const lastInput = document.getElementById('quickAddLastName');
    const previewEl = document.getElementById('quickAddUsernamePreview');
    const rolePreviewEl = document.getElementById('quickAddRolePreview');
    const roleAdmin = document.getElementById('roleAdmin');

    const first = (firstInput ? firstInput.value : '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const last = (lastInput ? lastInput.value : '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

    const username = (first && last) ? `${first}_${last}` : (first ? `${first}_` : 'first_last');
    if (previewEl) previewEl.textContent = username;

    const isAdmin = roleAdmin && roleAdmin.checked;
    if (rolePreviewEl) {
        rolePreviewEl.innerHTML = isAdmin 
            ? '<i class="fa fa-shield-alt me-1 text-warning"></i> Role: Admin' 
            : '<i class="fa fa-user me-1 text-primary"></i> Role: Staff';
    }
}

async function submitQuickAddUser() {
    const firstInput = document.getElementById('quickAddFirstName');
    const lastInput = document.getElementById('quickAddLastName');
    const targetInput = document.getElementById('quickAddTargetField');
    const roleAdmin = document.getElementById('roleAdmin');
    const btnSubmit = document.getElementById('btnSubmitQuickAdd');

    const firstName = firstInput ? firstInput.value.trim() : '';
    const lastName = lastInput ? lastInput.value.trim() : '';
    const role = (roleAdmin && roleAdmin.checked) ? 'admin' : 'staff';
    const targetField = targetInput ? targetInput.value : 'assigned_to';

    if (!firstName || !lastName) {
        showToast('Both First Name and Last Name are required.', true);
        return;
    }

    if (btnSubmit) {
        btnSubmit.disabled = true;
        btnSubmit.innerHTML = '<i class="fa fa-spinner fa-spin me-1"></i> Registering...';
    }

    try {
        const resp = await fetch('/api/users/quick-add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                first_name: firstName,
                last_name: lastName,
                role: role
            })
        });

        const res = await resp.json();
        if (res.success && res.user) {
            const newUser = res.user;
            showToast(res.message || `Employee ${newUser.username} registered!`, false);

            const exists = assignableUsersList.some(u => u.username.toLowerCase() === newUser.username.toLowerCase());
            if (!exists) {
                assignableUsersList.push(newUser);
                updateAssignmentFilterDropdown();
            }

            if (targetField === 'assigned') {
                selectFilterCombobox('assigned', newUser.username);
            } else if (targetField === 'coworker') {
                selectFilterCombobox('coworker', newUser.username);
            } else {
                selectComboboxUser(targetField, newUser.username);
            }
            closeQuickAddModal();
        } else {
            showToast(res.error || 'Failed to register employee', true);
        }
    } catch (err) {
        console.error('Error in submitQuickAddUser:', err);
        showToast('Network error while registering employee', true);
    } finally {
        if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = '<i class="fa fa-user-plus me-1"></i> Register & Assign';
        }
    }
}

// Close combobox dropdowns on outside click
document.addEventListener('click', (e) => {
    const d1 = document.getElementById('assignedToDropdown');
    const w1 = document.getElementById('assignedToComboboxWrapper');
    if (d1 && w1 && !w1.contains(e.target)) {
        d1.style.display = 'none';
    }

    const d2 = document.getElementById('coworkerDropdown');
    const w2 = document.getElementById('coworkerComboboxWrapper');
    if (d2 && w2 && !w2.contains(e.target)) {
        d2.style.display = 'none';
    }

    const f1 = document.getElementById('filterAssignedDropdown');
    const fw1 = document.getElementById('filterAssignedWrapper');
    if (f1 && fw1 && !fw1.contains(e.target)) {
        f1.style.display = 'none';
    }

    const f2 = document.getElementById('filterCoworkerDropdown');
    const fw2 = document.getElementById('filterCoworkerWrapper');
    if (f2 && fw2 && !fw2.contains(e.target)) {
        f2.style.display = 'none';
    }

    const f3 = document.getElementById('filterCustomerDropdown');
    const fw3 = document.getElementById('filterCustomerWrapper');
    if (f3 && fw3 && !fw3.contains(e.target)) {
        f3.style.display = 'none';
    }
});

const pendingInlineUploadPromises = new Set();
let inlineUploadEpoch = 0;

function resetInlineUploadsForTicket() {
    inlineUploadEpoch += 1;
    pendingInlineUploadPromises.clear();
}

function trackInlineUpload(promise) {
    const epoch = inlineUploadEpoch;
    pendingInlineUploadPromises.add(promise);
    promise.finally(() => {
        if (epoch === inlineUploadEpoch) {
            pendingInlineUploadPromises.delete(promise);
        }
    });
    return promise;
}

async function waitForPendingInlineUploads() {
    if (pendingInlineUploadPromises.size === 0) return;
    await Promise.allSettled([...pendingInlineUploadPromises]);
}

function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('Failed to read clipboard image'));
        reader.readAsDataURL(blob);
    });
}

/**
 * Sanitize rich email or DevOps HTML for safe loading into RoosterJS while
 * preserving Outlook-compatible inline styles, tables, colors, highlights, and code blocks.
 *
 * @param {string} html - Raw HTML string from SQL draft or clipboard
 * @returns {string} Sanitized HTML string
 */
function sanitizeRichEditorHtml(html) {
    if (!html) return '';
    if (typeof DOMPurify === 'undefined') {
        return escapeHtml(html);
    }
    return DOMPurify.sanitize(html, {
        ADD_TAGS: [
            'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'strike',
            'sub', 'sup', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr',
            'mark', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
            'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col', 'img'
        ],
        ADD_ATTR: [
            'src', 'alt', 'title', 'href', 'target', 'data-cid', 'class', 'style',
            'color', 'face', 'size', 'align', 'valign', 'bgcolor', 'border',
            'cellpadding', 'cellspacing', 'width', 'height', 'colspan', 'rowspan'
        ],
        ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid):|data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);base64,|blob:|\/[^/]|#)/i
    });
}

function walkContentModelGroup(group, visitors) {
    if (!group || !Array.isArray(group.blocks)) return;
    for (let bIdx = 0; bIdx < group.blocks.length; bIdx++) {
        const block = group.blocks[bIdx];
        if (!block) continue;
        if (block.blockType === 'Paragraph' && Array.isArray(block.segments)) {
            if (typeof visitors.onParagraph === 'function') {
                visitors.onParagraph(block);
            }
            for (let sIdx = 0; sIdx < block.segments.length; sIdx++) {
                const seg = block.segments[sIdx];
                if (!seg) continue;
                if (seg.segmentType === 'Image' && typeof visitors.onImage === 'function') {
                    visitors.onImage(seg, block, sIdx);
                } else if (seg.segmentType === 'General' && Array.isArray(seg.blocks)) {
                    walkContentModelGroup(seg, visitors);
                }
            }
        } else if (block.blockType === 'Table' && Array.isArray(block.rows)) {
            if (typeof visitors.onTable === 'function') {
                visitors.onTable(block);
            }
            block.rows.forEach(row => {
                if (!row || !Array.isArray(row.cells)) return;
                row.cells.forEach(cell => {
                    if (typeof visitors.onCell === 'function') {
                        visitors.onCell(cell);
                    }
                    walkContentModelGroup(cell, visitors);
                });
            });
        } else if (Array.isArray(block.blocks)) {
            walkContentModelGroup(block, visitors);
        }
    }
}

function replaceEditorImageSrc(editorInstance, oldSrc, res) {
    if (!editorInstance || !editorInstance.element || !res || !res.url) return;
    let modelUpdated = false;
    if (editorInstance.rooster && typeof editorInstance.rooster.formatContentModel === 'function') {
        editorInstance.rooster.formatContentModel((model) => {
            walkContentModelGroup(model, {
                onImage: (seg) => {
                    if (seg.src === oldSrc) {
                        seg.src = res.url;
                        seg.alt = res.name || seg.alt || 'image';
                        seg.title = res.cid || seg.title || '';
                        modelUpdated = true;
                    }
                }
            });
            return modelUpdated;
        }, { changeSource: 'ReplaceImage' });
    }

    let domUpdated = false;
    editorInstance.element.querySelectorAll('img').forEach(img => {
        const attrSrc = img.getAttribute('src');
        if (attrSrc === oldSrc || img.src === oldSrc) {
            img.setAttribute('src', res.url);
            img.setAttribute('alt', res.name || img.getAttribute('alt') || 'image');
            img.setAttribute('title', res.cid || img.getAttribute('title') || '');
            domUpdated = true;
        }
    });
    if (domUpdated && !modelUpdated && editorInstance.rooster && typeof editorInstance.rooster.triggerContentChangedEvent === 'function') {
        editorInstance.rooster.triggerContentChangedEvent('ReplaceImage');
    }
}

async function insertPastedImageFile(editorInstance, blob, targetRange = null) {
    if (!editorInstance || !blob) return;
    const rawName = (blob.name || '').trim();
    const isGenericName = !rawName || rawName === 'image.png' || rawName === 'blob';
    const fallbackName = isGenericName ? `pasted_image_${Date.now()}.png` : rawName;
    const uploadFile = blob instanceof File && !isGenericName
        ? blob
        : new File([blob], fallbackName, { type: blob.type || 'image/png' });

    let dataUrl = null;
    try {
        dataUrl = await readBlobAsDataUrl(uploadFile);
        editorInstance.commands.insertImage(dataUrl, fallbackName, '', targetRange);
    } catch (readErr) {
        console.error('Failed to preview pasted image:', readErr);
    }

    const res = await uploadInlineImageFile(uploadFile);
    if (res && res.url) {
        if (dataUrl) {
            replaceEditorImageSrc(editorInstance, dataUrl, res);
        } else {
            editorInstance.commands.insertImage(res.url, res.name || fallbackName, res.cid || '', targetRange);
        }
    } else if (!dataUrl) {
        showToast('Failed to attach pasted inline image.', true);
    }
}

async function insertPastedImageFilesSequentially(editorInstance, files, initialRange = null) {
    for (let i = 0; i < files.length; i++) {
        await insertPastedImageFile(editorInstance, files[i], i === 0 ? initialRange : null);
    }
}

function extractClipboardImageFiles(clipboardData) {
    const images = [];
    if (!clipboardData) return images;

    const imageExtRegex = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
    if (clipboardData.items) {
        for (const item of clipboardData.items) {
            if (item.type && item.type.indexOf('image') === 0) {
                const file = item.getAsFile();
                if (file) images.push(file);
            } else if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file && ((file.type && file.type.startsWith('image/')) || imageExtRegex.test(file.name || ''))) {
                    images.push(file);
                }
            }
        }
    }

    if (images.length === 0 && clipboardData.files) {
        for (const file of clipboardData.files) {
            if ((file.type && file.type.startsWith('image/')) || imageExtRegex.test(file.name || '')) {
                images.push(file);
            }
        }
    }
    return images;
}

async function convertHtmlImgSrcToInline(imgEl, clipboardFiles = []) {
    const src = (imgEl.getAttribute('src') || '').trim();
    if (!src || src.includes('/api/inline_image/')) return;

    try {
        let file = null;
        if (src.startsWith('data:image/')) {
            const resp = await fetch(src);
            const blob = await resp.blob();
            const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0];
            file = new File([blob], `pasted_image_${Date.now()}.${ext}`, { type: blob.type || 'image/png' });
        } else if (src.startsWith('blob:') || src.startsWith('/api/view_attachment') || src.startsWith('api/view_attachment') || src.startsWith(`${window.location.origin}/api/view_attachment`)) {
            const fetchUrl = src.startsWith('api/view_attachment') ? `/${src}` : src;
            const resp = await fetch(fetchUrl);
            if (!resp.ok) return;
            const blob = await resp.blob();
            if (!blob.type || !blob.type.startsWith('image/')) return;
            const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0];
            file = new File([blob], `inline_image_${Date.now()}.${ext}`, { type: blob.type });
        } else if (src.startsWith('file:')) {
            // Desktop Word/Outlook pastes put unreachable file:/// paths in HTML alongside a clipboard bitmap.
            if (Array.isArray(clipboardFiles) && clipboardFiles.length > 0) {
                file = clipboardFiles.shift();
            } else {
                imgEl.remove();
                return;
            }
        }

        if (file) {
            const res = await uploadInlineImageFile(file);
            if (res && res.url) {
                imgEl.setAttribute('src', res.url);
                imgEl.setAttribute('title', res.cid || '');
                if (!imgEl.getAttribute('alt')) imgEl.setAttribute('alt', res.name || 'image');
            }
        }
    } catch (err) {
        console.warn('Could not normalize pasted HTML image:', err);
    }
}

function isMeaningfulMixedHtml(htmlString) {
    if (!htmlString) return false;
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlString, 'text/html');
        const text = (doc.body ? doc.body.textContent : '').replace(/\u00a0/g, ' ').trim();
        if (text.length > 0) return true;
        return Boolean(doc.body && doc.body.querySelector('table, ul, ol, pre, blockquote, h1, h2, h3, h4, a'));
    } catch (_) {
        return false;
    }
}

async function processAndInsertPastedHtml(editorInstance, htmlString, clipboardFiles = [], targetRange = null) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, 'text/html');
    const imgs = Array.from(doc.querySelectorAll('img'));
    const availableClipboardFiles = Array.isArray(clipboardFiles) ? [...clipboardFiles] : [];
    for (const imgEl of imgs) {
        await convertHtmlImgSrcToInline(imgEl, availableClipboardFiles);
    }

    const cleanHtml = sanitizeRichEditorHtml(doc.body.innerHTML);
    if (cleanHtml && editorInstance) {
        editorInstance.commands.insertHTML(cleanHtml, targetRange);
    }
}

async function uploadInlineImageFile(file) {
    const formData = new FormData();
    formData.append('file', file);
    try {
        const resp = await fetch('/api/upload_inline_image', {
            method: 'POST',
            body: formData
        });
        if (resp.ok) {
            return await resp.json();
        }
    } catch (err) {
        console.error('Failed to upload inline image:', err);
    }
    return null;
}

let devopsDescEditor = null;
let devopsReproEditor = null;
const activeRichEditors = new Set();
let richEditorThemeObserverInitialized = false;

const OUTLOOK_TEXT_PALETTE = [
    '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#efefef', '#ffffff',
    '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff',
    '#9900ff', '#ff00ff', '#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3',
    '#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc', '#cc4125', '#e06666', '#f6b26b', '#ffd966',
    '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0', '#0078d4', '#107c10'
];

const OUTLOOK_HIGHLIGHT_PALETTE = [
    '#fff176', '#a7f3d0', '#67e8f9', '#fbcfe8', '#bfdbfe',
    '#fed7aa', '#fecaca', '#ddd6fe', '#e5e7eb', '#fde047',
    '#4ade80', '#22d3ee', '#f472b6', '#60a5fa', '#f87171'
];

function ensureDarkModeEditorSyncObserver() {
    if (richEditorThemeObserverInitialized || !document.body) return;
    richEditorThemeObserverInitialized = true;
    const observer = new MutationObserver(() => {
        const isDark = document.body.classList.contains('dark-mode');
        activeRichEditors.forEach(wrapper => {
            if (wrapper && wrapper.rooster && typeof wrapper.rooster.setDarkModeState === 'function') {
                wrapper.rooster.setDarkModeState(isDark);
            }
        });
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function getSelectionRangeInside(container) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    return container.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
}

function restoreSelectionRange(container, savedRange) {
    if (!container) return;
    container.focus();
    const sel = window.getSelection();
    if (!sel) return;

    if (savedRange && container.contains(savedRange.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedRange);
        return;
    }

    // If selection is missing or outside the editor, place a collapsed caret at the end
    // so toolbar formatting/table/image commands always have an active target inside RoosterJS.
    if (sel.rangeCount === 0 || !container.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        const range = document.createRange();
        range.selectNodeContents(container);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
    }
}

function closeAllRibbonPopovers(exceptToolbar = null) {
    document.querySelectorAll('.ribbon-popover').forEach(panel => {
        if (!exceptToolbar || !exceptToolbar.contains(panel)) {
            panel.classList.add('d-none');
        } else if (!panel.dataset.keepOpen) {
            panel.classList.add('d-none');
        }
    });
}

function positionRibbonPopover(trigger, panel) {
    if (!trigger || !panel) return;
    panel.classList.remove('d-none');

    const triggerRect = trigger.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const margin = 18;

    let left = triggerRect.left;
    if (left + panelRect.width > window.innerWidth - margin) {
        left = window.innerWidth - panelRect.width - margin;
    }
    if (left < 8) left = 8;

    let top = triggerRect.bottom + 4;
    if (top + panelRect.height > window.innerHeight - 10) {
        const aboveTop = triggerRect.top - panelRect.height - 4;
        if (aboveTop >= 8) {
            top = aboveTop;
        }
    }

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
}

function populateColorSwatchGrid(gridEl, colors, onSelect) {
    if (!gridEl) return;
    gridEl._onSelectHandler = onSelect;
    if (gridEl.dataset.populated === 'true') return;
    gridEl.dataset.populated = 'true';
    colors.forEach(hex => {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.className = 'color-swatch-btn';
        swatch.style.backgroundColor = hex;
        swatch.title = hex;
        swatch.setAttribute('aria-label', `Color ${hex}`);
        swatch.onmousedown = (e) => e.preventDefault();
        swatch.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (typeof gridEl._onSelectHandler === 'function') {
                gridEl._onSelectHandler(hex);
            }
        };
        gridEl.appendChild(swatch);
    });
}

function buildTablePickerGrid(gridEl, labelEl, onInsert) {
    if (!gridEl) return;
    gridEl._onSelectHandler = onInsert;
    if (gridEl.dataset.populated === 'true') return;
    gridEl.dataset.populated = 'true';
    const maxRows = 6;
    const maxCols = 6;

    const highlightCells = (hoverRow, hoverCol) => {
        gridEl.querySelectorAll('.table-grid-cell').forEach(cell => {
            const r = Number(cell.dataset.row);
            const c = Number(cell.dataset.col);
            cell.classList.toggle('is-highlighted', r <= hoverRow && c <= hoverCol);
        });
        if (labelEl) {
            labelEl.textContent = `Insert Table (${hoverCol} × ${hoverRow})`;
        }
    };

    for (let r = 1; r <= maxRows; r++) {
        for (let c = 1; c <= maxCols; c++) {
            const cell = document.createElement('button');
            cell.type = 'button';
            cell.className = 'table-grid-cell';
            cell.dataset.row = String(r);
            cell.dataset.col = String(c);
            cell.title = `${c} × ${r} Table`;
            cell.onmousedown = (e) => e.preventDefault();
            cell.onmouseenter = () => highlightCells(r, c);
            cell.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (typeof gridEl._onSelectHandler === 'function') {
                    gridEl._onSelectHandler(c, r);
                }
            };
            gridEl.appendChild(cell);
        }
    }
    highlightCells(3, 3);
}

function getSelectedLinkAnchor(container) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.anchorNode;
    while (node && node !== container) {
        if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'A') {
            return node;
        }
        node = node.parentNode;
    }
    return null;
}

function getEnclosingTableCell(container) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.anchorNode;
    while (node && node !== container) {
        if (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'TD' || node.tagName === 'TH')) {
            return node;
        }
        node = node.parentNode;
    }
    return null;
}

function insertCodeBlockInEditor(editorWrapper) {
    const R = window.RoosterModules;
    if (!editorWrapper || !editorWrapper.rooster) return;
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString() : '';
    const escapedText = escapeHtml(selectedText || '// Enter code here');
    const codeHtml = `<pre style="background:#f4f6f8;color:#1e293b;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;white-space:pre-wrap;margin:8px 0;"><code>${escapedText}</code></pre><p><br></p>`;
    editorWrapper.commands.insertHTML(codeHtml);
    if (R && typeof R.getFormatState === 'function') {
        updateRichEditorToolbar(editorWrapper, editorWrapper.toolbarId);
    }
}

function insertHorizontalRuleInEditor(editorWrapper) {
    const R = window.RoosterModules;
    if (!editorWrapper || !editorWrapper.rooster) return;
    const beforeCount = editorWrapper.element.querySelectorAll('hr').length;

    if (R && typeof R.createDivider === 'function' && typeof editorWrapper.rooster.formatContentModel === 'function') {
        editorWrapper.rooster.formatContentModel((model) => {
            if (typeof R.createParagraph === 'function' && Array.isArray(model.blocks)) {
                const divider = R.createDivider('hr', {
                    marginTop: '12px',
                    marginBottom: '12px'
                });
                model.blocks.push(divider);
                model.blocks.push(R.createParagraph());
                return true;
            }
            return false;
        }, { changeSource: 'InsertDivider' });
    }

    const afterCount = editorWrapper.element.querySelectorAll('hr').length;
    if (afterCount === beforeCount) {
        editorWrapper.commands.insertHTML('<hr style="border:none;border-top:2px solid #94a3b8;margin:12px 0;"><p><br></p>');
    } else {
        const hrs = editorWrapper.element.querySelectorAll('hr');
        const lastHr = hrs[hrs.length - 1];
        if (lastHr) {
            lastHr.style.border = 'none';
            lastHr.style.borderTop = '2px solid #94a3b8';
            lastHr.style.margin = '12px 0';
        }
    }
}

function toggleInlineCodeInEditor(editorWrapper) {
    const R = window.RoosterModules;
    if (!editorWrapper || !editorWrapper.rooster) return;
    if (R && typeof R.toggleCode === 'function') {
        R.toggleCode(editorWrapper.rooster);
        return;
    }
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString() : '';
    if (!selectedText) return;
    const inlineHtml = `<code style="background:#f1f5f9;color:#be123c;padding:1px 5px;border-radius:4px;font-family:Consolas,Monaco,'Courier New',monospace;font-size:0.9em;">${escapeHtml(selectedText)}</code>`;
    editorWrapper.commands.insertHTML(inlineHtml);
}

function insertOutlookTableInEditor(editorWrapper, cols, rows) {
    const R = window.RoosterModules;
    if (!editorWrapper || !editorWrapper.rooster) return;
    const beforeCount = editorWrapper.element.querySelectorAll('table').length;

    if (R && typeof R.insertTable === 'function') {
        try {
            R.insertTable(editorWrapper.rooster, cols, rows);
        } catch (err) {
            console.warn('RoosterJS insertTable failed, using HTML fallback:', err);
        }
    }

    const afterCount = editorWrapper.element.querySelectorAll('table').length;
    if (afterCount > beforeCount) {
        if (typeof editorWrapper.rooster.formatContentModel === 'function') {
            editorWrapper.rooster.formatContentModel((model) => {
                walkContentModelGroup(model, {
                    onTable: (tbl) => {
                        tbl.format = tbl.format || {};
                        if (!tbl.format.borderCollapse) tbl.format.borderCollapse = 'collapse';
                        if (!tbl.format.width) tbl.format.width = '100%';
                        if (!tbl.format.marginTop) tbl.format.marginTop = '8px';
                        if (!tbl.format.marginBottom) tbl.format.marginBottom = '8px';
                    },
                    onCell: (cell) => {
                        cell.format = cell.format || {};
                        if (!cell.format.borderTop) cell.format.borderTop = '1px solid #cbd5e1';
                        if (!cell.format.borderRight) cell.format.borderRight = '1px solid #cbd5e1';
                        if (!cell.format.borderBottom) cell.format.borderBottom = '1px solid #cbd5e1';
                        if (!cell.format.borderLeft) cell.format.borderLeft = '1px solid #cbd5e1';
                        if (!cell.format.paddingTop) cell.format.paddingTop = '6px';
                        if (!cell.format.paddingBottom) cell.format.paddingBottom = '6px';
                        if (!cell.format.paddingLeft) cell.format.paddingLeft = '10px';
                        if (!cell.format.paddingRight) cell.format.paddingRight = '10px';
                        if (!cell.format.verticalAlign) cell.format.verticalAlign = 'top';
                    }
                });
                return true;
            }, { changeSource: 'Format' });
        }
        return;
    }

    let tableHtml = '<table style="border-collapse:collapse;width:100%;margin:8px 0;"><tbody>';
    for (let r = 0; r < rows; r++) {
        tableHtml += '<tr>';
        for (let c = 0; c < cols; c++) {
            const tag = r === 0 ? 'th' : 'td';
            const bg = r === 0 ? 'background:#e8f1fa;font-weight:600;' : '';
            tableHtml += `<${tag} style="border:1px solid #cbd5e1;padding:6px 10px;${bg}"><br></${tag}>`;
        }
        tableHtml += '</tr>';
    }
    tableHtml += '</tbody></table><p><br></p>';
    editorWrapper.commands.insertHTML(tableHtml);
}

/**
 * Initialize a RoosterJS v9 Content Model editor instance with Outlook-style
 * 2-row ribbon controls, immediate inline image upload, and theme sync.
 *
 * @param {string} elementId - Editor container element ID
 * @param {string} toolbarId - Outlook ribbon container ID
 * @param {string} imageInputId - Hidden file input ID for image insertion
 * @returns {Object|null} Unified editor wrapper interface
 */
function setupRichEditorHelper(elementId, toolbarId, imageInputId) {
    const editorElem = document.getElementById(elementId);
    const R = window.RoosterModules;
    if (!editorElem || !R || typeof R.Editor !== 'function') return null;

    if (editorElem._editorAbortController) {
        editorElem._editorAbortController.abort();
    }
    const listenerAbort = new AbortController();
    editorElem._editorAbortController = listenerAbort;

    ensureDarkModeEditorSyncObserver();

    let savedRange = null;
    let isEditableState = true;
    const isDark = document.body.classList.contains('dark-mode');

    const wrapper = {
        element: editorElem,
        toolbarId: toolbarId,
        rooster: null,
        getHTML: () => {
            if (!wrapper.rooster) return '';
            if (typeof R.exportContent === 'function') {
                return R.exportContent(wrapper.rooster, 'HTML') || '';
            }
            return editorElem.innerHTML || '';
        },
        setEditable: (editable) => {
            isEditableState = !!editable;
            editorElem.contentEditable = isEditableState ? 'true' : 'false';
            editorElem.classList.toggle('is-readonly', !isEditableState);
            const tb = document.getElementById(toolbarId);
            if (tb) {
                tb.querySelectorAll('button, select, input').forEach(el => {
                    el.disabled = !isEditableState;
                });
            }
        },
        commands: {
            setContent: (html) => {
                if (!wrapper.rooster) return;
                const clean = html || '';
                if (typeof R.setContent === 'function') {
                    R.setContent(wrapper.rooster, clean);
                } else if (typeof R.createModelFromHtml === 'function' && typeof wrapper.rooster.formatContentModel === 'function') {
                    wrapper.rooster.formatContentModel((model) => {
                        const parsed = R.createModelFromHtml(clean);
                        model.blocks = parsed && Array.isArray(parsed.blocks) ? parsed.blocks : [];
                        return true;
                    }, { changeSource: 'SetContent' });
                } else {
                    editorElem.innerHTML = clean;
                    if (typeof wrapper.rooster.triggerContentChangedEvent === 'function') {
                        wrapper.rooster.triggerContentChangedEvent('SetContent');
                    }
                }
                savedRange = null;
                updateRichEditorToolbar(wrapper, toolbarId);
            },
            focus: () => {
                if (wrapper.rooster && typeof wrapper.rooster.focus === 'function') {
                    wrapper.rooster.focus();
                } else {
                    editorElem.focus();
                }
            },
            insertHTML: (html, targetRange = null) => {
                if (!wrapper.rooster) return;
                restoreSelectionRange(editorElem, targetRange || savedRange);
                if (typeof R.insertContent === 'function') {
                    R.insertContent(wrapper.rooster, html);
                } else if (typeof R.createModelFromHtml === 'function' && typeof R.mergeModel === 'function' && typeof wrapper.rooster.formatContentModel === 'function') {
                    wrapper.rooster.formatContentModel((model, context) => {
                        const doc = R.createModelFromHtml(html || '');
                        if (doc && Array.isArray(doc.blocks) && doc.blocks.length > 0) {
                            R.mergeModel(model, doc, context, { mergeFormat: 'mergeAll' });
                            return true;
                        }
                        return false;
                    }, { changeSource: 'InsertHTML' });
                } else {
                    document.execCommand('insertHTML', false, html);
                    if (typeof wrapper.rooster.triggerContentChangedEvent === 'function') {
                        wrapper.rooster.triggerContentChangedEvent('InsertHTML');
                    }
                }
                savedRange = getSelectionRangeInside(editorElem);
            },
            insertImage: (src, alt = 'image', title = '', targetRange = null) => {
                if (!wrapper.rooster) return;
                restoreSelectionRange(editorElem, targetRange || savedRange);
                const beforeCount = editorElem.querySelectorAll('img').length;
                if (typeof R.insertImage === 'function') {
                    R.insertImage(wrapper.rooster, src);
                    if (typeof wrapper.rooster.formatContentModel === 'function') {
                        wrapper.rooster.formatContentModel((model) => {
                            let changed = false;
                            walkContentModelGroup(model, {
                                onImage: (seg) => {
                                    if (seg.src === src) {
                                        if (alt) seg.alt = alt;
                                        if (title) seg.title = title;
                                        seg.format = seg.format || {};
                                        seg.format.maxWidth = '100%';
                                        seg.format.height = 'auto';
                                        changed = true;
                                    }
                                }
                            });
                            return changed;
                        }, { changeSource: 'Format' });
                    }
                    editorElem.querySelectorAll('img').forEach(img => {
                        if (img.getAttribute('src') === src || img.src === src) {
                            if (alt) img.setAttribute('alt', alt);
                            if (title) img.setAttribute('title', title);
                            img.style.maxWidth = '100%';
                            img.style.height = 'auto';
                        }
                    });
                }
                if (editorElem.querySelectorAll('img').length === beforeCount) {
                    const imgHtml = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" title="${escapeHtml(title)}" style="max-width:100%;height:auto;">`;
                    wrapper.commands.insertHTML(imgHtml, targetRange);
                }
                savedRange = getSelectionRangeInside(editorElem);
            }
        },
        destroy: () => {
            activeRichEditors.delete(wrapper);
            listenerAbort.abort();
            if (editorElem._editorAbortController === listenerAbort) {
                editorElem._editorAbortController = null;
            }
            if (wrapper.rooster && typeof wrapper.rooster.dispose === 'function') {
                wrapper.rooster.dispose();
            }
            wrapper.rooster = null;
        }
    };

    const ribbonSyncPlugin = {
        getName: () => 'RibbonSyncPlugin',
        initialize: () => {},
        dispose: () => {},
        onPluginEvent: () => {
            const currentRange = getSelectionRangeInside(editorElem);
            if (currentRange) savedRange = currentRange;
            updateRichEditorToolbar(wrapper, toolbarId);
        }
    };

    const plugins = [];
    if (typeof R.EditPlugin === 'function') plugins.push(new R.EditPlugin());
    if (typeof R.PastePlugin === 'function') plugins.push(new R.PastePlugin());
    if (typeof R.TableEditPlugin === 'function') plugins.push(new R.TableEditPlugin());
    if (typeof R.ImageEditPlugin === 'function') plugins.push(new R.ImageEditPlugin());
    if (typeof R.ShortcutPlugin === 'function') plugins.push(new R.ShortcutPlugin());
    if (typeof R.AutoFormatPlugin === 'function') plugins.push(new R.AutoFormatPlugin());
    plugins.push(ribbonSyncPlugin);

    editorElem.classList.add('rooster-editor-canvas');
    editorElem.setAttribute('spellcheck', 'true');

    wrapper.rooster = new R.Editor(editorElem, {
        plugins: plugins,
        inDarkMode: isDark,
        defaultSegmentFormat: {
            fontFamily: "Calibri, 'Segoe UI', Arial, sans-serif",
            fontSize: '11pt'
        }
    });
    activeRichEditors.add(wrapper);

    // Intercept clipboard image files & inline HTML images before RoosterJS PastePlugin
    // so images upload via /api/upload_inline_image instead of bloating SQL drafts with base64.
    editorElem.addEventListener('paste', (e) => {
        if (!isEditableState) return;
        const currentRange = getSelectionRangeInside(editorElem);
        if (currentRange) savedRange = currentRange;
        const clipboardData = e.clipboardData || e.originalEvent?.clipboardData;
        if (!clipboardData) return;

        const imageFiles = extractClipboardImageFiles(clipboardData);
        const htmlData = clipboardData.getData('text/html');
        const hasMixedHtml = Boolean(htmlData && isMeaningfulMixedHtml(htmlData));

        if (htmlData && (/<img\b/i.test(htmlData) || (imageFiles.length > 0 && hasMixedHtml))) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const pasteRange = currentRange || savedRange;
            trackInlineUpload(processAndInsertPastedHtml(wrapper, htmlData, imageFiles, pasteRange));
            return;
        }

        if (imageFiles.length > 0) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const pasteRange = currentRange || savedRange;
            trackInlineUpload(insertPastedImageFilesSequentially(wrapper, imageFiles, pasteRange));
        }
    }, { capture: true, signal: listenerAbort.signal });

    editorElem.addEventListener('drop', (e) => {
        if (!isEditableState) return;
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            const imageExtRegex = /\.(png|jpe?g|gif|webp|bmp)$/i;
            const droppedFiles = Array.from(e.dataTransfer.files);
            const imageFiles = droppedFiles.filter(f => (f.type && f.type.startsWith('image/')) || imageExtRegex.test(f.name || ''));
            e.preventDefault();
            e.stopImmediatePropagation();
            if (imageFiles.length > 0) {
                const dropRange = getSelectionRangeInside(editorElem) || savedRange;
                trackInlineUpload(insertPastedImageFilesSequentially(wrapper, imageFiles, dropRange));
            } else {
                showToast('Drop non-image files in the Attachments zone below.', true);
            }
        }
    }, { capture: true, signal: listenerAbort.signal });

    ['keyup', 'mouseup', 'focus'].forEach(evtName => {
        editorElem.addEventListener(evtName, () => {
            const currentRange = getSelectionRangeInside(editorElem);
            if (currentRange) savedRange = currentRange;
            updateRichEditorToolbar(wrapper, toolbarId);
        }, { signal: listenerAbort.signal });
    });

    const toolbar = document.getElementById(toolbarId);
    if (toolbar) {
        // Reuse or portal popovers to document.body so scrollable modal/drawer panes,
        // CSS transforms, or repeated initRichEditors() calls never clip or lose them.
        if (!toolbar._ribbonPopoverPanels) {
            toolbar._ribbonPopoverPanels = new Map();
            toolbar.querySelectorAll('[data-popover-panel]').forEach(panel => {
                const key = panel.getAttribute('data-popover-panel');
                if (key) {
                    panel.setAttribute('data-owner-toolbar', toolbarId);
                    toolbar._ribbonPopoverPanels.set(key, panel);
                    document.body.appendChild(panel);
                }
            });
        }
        const popoverPanels = toolbar._ribbonPopoverPanels;

        const textColorPanel = popoverPanels.get('textColor');
        const highlightColorPanel = popoverPanels.get('highlightColor');
        const tablePickerPanel = popoverPanels.get('tablePicker');

        const textColorGrid = textColorPanel ? textColorPanel.querySelector('[data-color-grid="textColor"]') : null;
        const highlightColorGrid = highlightColorPanel ? highlightColorPanel.querySelector('[data-color-grid="highlightColor"]') : null;
        const tableGrid = tablePickerPanel ? tablePickerPanel.querySelector('[data-table-grid]') : null;
        const tableGridLabel = tablePickerPanel ? tablePickerPanel.querySelector('[data-table-grid-label]') : null;

        const applyTextColor = (hex) => {
            restoreSelectionRange(editorElem, savedRange);
            if (typeof R.setTextColor === 'function') {
                R.setTextColor(wrapper.rooster, hex);
            } else if (hex) {
                document.execCommand('foreColor', false, hex);
            }
            if (hex) {
                const bar = toolbar.querySelector('[data-color-indicator="textColor"]');
                if (bar) bar.style.backgroundColor = hex;
            }
            savedRange = getSelectionRangeInside(editorElem);
            updateRichEditorToolbar(wrapper, toolbarId);
        };

        const applyHighlightColor = (hex) => {
            restoreSelectionRange(editorElem, savedRange);
            if (typeof R.setBackgroundColor === 'function') {
                R.setBackgroundColor(wrapper.rooster, hex);
            } else if (hex) {
                document.execCommand('hiliteColor', false, hex);
            }
            if (hex) {
                const bar = toolbar.querySelector('[data-color-indicator="highlightColor"]');
                if (bar) bar.style.backgroundColor = hex;
            }
            savedRange = getSelectionRangeInside(editorElem);
            updateRichEditorToolbar(wrapper, toolbarId);
        };

        populateColorSwatchGrid(textColorGrid, OUTLOOK_TEXT_PALETTE, (hex) => {
            applyTextColor(hex);
            closeAllRibbonPopovers();
        });

        populateColorSwatchGrid(highlightColorGrid, OUTLOOK_HIGHLIGHT_PALETTE, (hex) => {
            applyHighlightColor(hex);
            closeAllRibbonPopovers();
        });

        buildTablePickerGrid(tableGrid, tableGridLabel, (cols, rows) => {
            restoreSelectionRange(editorElem, savedRange);
            insertOutlookTableInEditor(wrapper, cols, rows);
            savedRange = getSelectionRangeInside(editorElem);
            closeAllRibbonPopovers();
            updateRichEditorToolbar(wrapper, toolbarId);
        });

        [textColorPanel, highlightColorPanel].forEach(panel => {
            if (!panel) return;
            panel.querySelectorAll('.ribbon-color-input').forEach(input => {
                input.oninput = (e) => {
                    if (!isEditableState) return;
                    const target = input.getAttribute('data-custom-color');
                    const hex = e.target.value;
                    if (target === 'textColor') applyTextColor(hex);
                    else if (target === 'highlightColor') applyHighlightColor(hex);
                };
            });
            panel.querySelectorAll('[data-reset-color]').forEach(btn => {
                btn.onmousedown = (e) => e.preventDefault();
                btn.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isEditableState) return;
                    const target = btn.getAttribute('data-reset-color');
                    if (target === 'textColor') applyTextColor(null);
                    else if (target === 'highlightColor') applyHighlightColor(null);
                    closeAllRibbonPopovers();
                };
            });
        });

        toolbar.querySelectorAll('[data-popover-trigger]').forEach(trigger => {
            trigger.onmousedown = (e) => e.preventDefault();
            trigger.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isEditableState) return;
                const key = trigger.getAttribute('data-popover-trigger');
                const panel = popoverPanels.get(key);
                const wasHidden = panel ? panel.classList.contains('d-none') : true;
                closeAllRibbonPopovers();
                if (panel && wasHidden) {
                    positionRibbonPopover(trigger, panel);
                }
            };
        });

        toolbar.querySelectorAll('.ribbon-select').forEach(select => {
            select.onchange = (e) => {
                if (!isEditableState) return;
                const action = select.getAttribute('data-action');
                const val = e.target.value;
                restoreSelectionRange(editorElem, savedRange);
                if (action === 'fontFamily' && typeof R.setFontName === 'function' && val) {
                    R.setFontName(wrapper.rooster, val);
                } else if (action === 'fontSize' && typeof R.setFontSize === 'function' && val) {
                    R.setFontSize(wrapper.rooster, val);
                } else if (action === 'heading' && typeof R.setHeadingLevel === 'function') {
                    R.setHeadingLevel(wrapper.rooster, Number(val) || 0);
                }
                savedRange = getSelectionRangeInside(editorElem);
                updateRichEditorToolbar(wrapper, toolbarId);
            };
        });

        const cellColorInput = toolbar.querySelector('[data-action="tableCellColor"]');
        if (cellColorInput) {
            cellColorInput.oninput = (e) => {
                if (!isEditableState) return;
                restoreSelectionRange(editorElem, savedRange);
                if (typeof R.setTableCellShade === 'function') {
                    R.setTableCellShade(wrapper.rooster, e.target.value);
                } else {
                    const cell = getEnclosingTableCell(editorElem);
                    if (cell) {
                        cell.style.backgroundColor = e.target.value;
                        if (typeof wrapper.rooster.triggerContentChangedEvent === 'function') {
                            wrapper.rooster.triggerContentChangedEvent('Format');
                        }
                    }
                }
            };
        }

        toolbar.querySelectorAll('.toolbar-btn[data-action]').forEach(btn => {
            btn.onmousedown = (e) => e.preventDefault();
            btn.onclick = (e) => {
                e.preventDefault();
                if (!isEditableState || !wrapper.rooster) return;
                const action = btn.getAttribute('data-action');
                closeAllRibbonPopovers();
                restoreSelectionRange(editorElem, savedRange);

                if (action === 'bold' && typeof R.toggleBold === 'function') R.toggleBold(wrapper.rooster);
                else if (action === 'italic' && typeof R.toggleItalic === 'function') R.toggleItalic(wrapper.rooster);
                else if (action === 'underline' && typeof R.toggleUnderline === 'function') R.toggleUnderline(wrapper.rooster);
                else if (action === 'strike' && typeof R.toggleStrikethrough === 'function') R.toggleStrikethrough(wrapper.rooster);
                else if (action === 'subscript' && typeof R.toggleSubscript === 'function') R.toggleSubscript(wrapper.rooster);
                else if (action === 'superscript' && typeof R.toggleSuperscript === 'function') R.toggleSuperscript(wrapper.rooster);
                else if (action === 'bulletList' && typeof R.toggleBullet === 'function') R.toggleBullet(wrapper.rooster);
                else if (action === 'orderedList' && typeof R.toggleNumbering === 'function') R.toggleNumbering(wrapper.rooster);
                else if (action === 'indent' && typeof R.setIndentation === 'function') R.setIndentation(wrapper.rooster, 'indent');
                else if (action === 'outdent' && typeof R.setIndentation === 'function') R.setIndentation(wrapper.rooster, 'outdent');
                else if (action === 'alignLeft' && typeof R.setAlignment === 'function') R.setAlignment(wrapper.rooster, 'left');
                else if (action === 'alignCenter' && typeof R.setAlignment === 'function') R.setAlignment(wrapper.rooster, 'center');
                else if (action === 'alignRight' && typeof R.setAlignment === 'function') R.setAlignment(wrapper.rooster, 'right');
                else if (action === 'alignJustify' && typeof R.setAlignment === 'function') R.setAlignment(wrapper.rooster, 'justify');
                else if (action === 'blockquote' && typeof R.toggleBlockQuote === 'function') R.toggleBlockQuote(wrapper.rooster);
                else if (action === 'clearFormat' && typeof R.clearFormat === 'function') R.clearFormat(wrapper.rooster);
                else if (action === 'undo' && typeof R.undo === 'function') R.undo(wrapper.rooster);
                else if (action === 'redo' && typeof R.redo === 'function') R.redo(wrapper.rooster);
                else if (action === 'inlineCode') toggleInlineCodeInEditor(wrapper);
                else if (action === 'codeBlock') insertCodeBlockInEditor(wrapper);
                else if (action === 'hr') insertHorizontalRuleInEditor(wrapper);
                else if (action === 'link') {
                    const existingAnchor = getSelectedLinkAnchor(editorElem);
                    const prevUrl = existingAnchor ? (existingAnchor.getAttribute('href') || '') : '';
                    const url = prompt('Enter link URL (leave empty to remove link):', prevUrl);
                    if (url === null) return;
                    restoreSelectionRange(editorElem, savedRange);
                    const trimmedUrl = url.trim();
                    if (trimmedUrl === '') {
                        if (typeof R.removeLink === 'function') R.removeLink(wrapper.rooster);
                    } else if (/^(javascript|vbscript|data):/i.test(trimmedUrl)) {
                        showToast('Unsafe link URL scheme is not allowed.', true);
                        return;
                    } else if (typeof R.insertLink === 'function') {
                        const normalizedUrl = /^(https?:|mailto:|tel:|\/|#)/i.test(trimmedUrl)
                            ? trimmedUrl
                            : `https://${trimmedUrl}`;
                        const selText = window.getSelection() ? window.getSelection().toString() : '';
                        R.insertLink(wrapper.rooster, normalizedUrl, normalizedUrl, selText || trimmedUrl, '_blank');
                    }
                } else if (action === 'image') {
                    const imgInput = document.getElementById(imageInputId);
                    if (imgInput) imgInput.click();
                } else if (action.startsWith('table') && typeof R.editTable === 'function') {
                    const opMap = {
                        tableInsertAbove: 'insertAbove',
                        tableInsertBelow: 'insertBelow',
                        tableInsertLeft: 'insertLeft',
                        tableInsertRight: 'insertRight',
                        tableDeleteRow: 'deleteRow',
                        tableDeleteColumn: 'deleteColumn',
                        tableMergeCells: 'mergeCells',
                        tableSplitCell: 'splitCell',
                        tableDelete: 'deleteTable'
                    };
                    const op = opMap[action];
                    if (op) R.editTable(wrapper.rooster, op);
                }

                savedRange = getSelectionRangeInside(editorElem);
                updateRichEditorToolbar(wrapper, toolbarId);
            };
        });
    }

    const imgInput = document.getElementById(imageInputId);
    if (imgInput) {
        imgInput.onchange = async (e) => {
            const file = e.target.files[0];
            if (file) {
                const uploadPromise = (async () => {
                    const res = await uploadInlineImageFile(file);
                    if (res && res.url && wrapper.rooster) {
                        wrapper.commands.insertImage(res.url, res.name || 'image', res.cid || '');
                    } else {
                        showToast('Failed to upload inline image.', true);
                    }
                })();
                trackInlineUpload(uploadPromise);
                await uploadPromise;
            }
            imgInput.value = '';
        };
    }

    editorElem._editorWrapper = wrapper;
    return wrapper;
}

function updateRichEditorToolbar(editorInstance, toolbarId) {
    if (!editorInstance || !editorInstance.rooster) return;
    const toolbar = document.getElementById(toolbarId);
    const R = window.RoosterModules;
    if (!toolbar || !R || typeof R.getFormatState !== 'function') return;

    let fmt = {};
    try {
        fmt = R.getFormatState(editorInstance.rooster) || {};
    } catch (_) {
        fmt = {};
    }

    const toggleActive = (action, active) => {
        const btn = toolbar.querySelector(`.toolbar-btn[data-action="${action}"]`);
        if (btn) btn.classList.toggle('is-active', !!active);
    };

    toggleActive('bold', fmt.isBold);
    toggleActive('italic', fmt.isItalic);
    toggleActive('underline', fmt.isUnderline);
    toggleActive('strike', fmt.isStrike);
    toggleActive('subscript', fmt.isSubscript);
    toggleActive('superscript', fmt.isSuperscript);
    toggleActive('bulletList', fmt.isBullet);
    toggleActive('orderedList', fmt.isNumbering);
    toggleActive('blockquote', fmt.isBlockQuote);
    toggleActive('inlineCode', fmt.isCode);
    toggleActive('link', fmt.canUnlink);
    toggleActive('alignLeft', fmt.textAlign === 'left' || fmt.textAlign === 'start');
    toggleActive('alignCenter', fmt.textAlign === 'center');
    toggleActive('alignRight', fmt.textAlign === 'right' || fmt.textAlign === 'end');
    toggleActive('alignJustify', fmt.textAlign === 'justify');

    const headingSelect = toolbar.querySelector('[data-action="heading"]');
    if (headingSelect) {
        headingSelect.value = fmt.headingLevel ? String(fmt.headingLevel) : '0';
    }

    const tableContextBar = toolbar.querySelector('[data-table-context-bar]');
    if (tableContextBar) {
        const inTable = Boolean(fmt.isInTable || getEnclosingTableCell(editorInstance.element));
        tableContextBar.classList.toggle('d-none', !inTable);
    }
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.ribbon-popover-anchor') && !e.target.closest('.ribbon-popover')) {
        closeAllRibbonPopovers();
    }
});

document.addEventListener('scroll', (e) => {
    const target = e.target;
    if (target && target.closest && (target.closest('.ribbon-popover') || target.closest('.rich-editor-surface'))) {
        return;
    }
    closeAllRibbonPopovers();
}, true);

window.addEventListener('resize', () => closeAllRibbonPopovers());

function initRichEditors() {
    if (replyEditor) {
        replyEditor.destroy();
        replyEditor = null;
    }
    replyEditor = setupRichEditorHelper('replyEditor', 'replyEditorToolbar', 'replyEditorImageInput');
    if (replyEditor && currentTicketIdStr) {
        if (pendingReplyDraftHtml !== null) {
            replyEditor.commands.setContent(pendingReplyDraftHtml);
            pendingReplyDraftHtml = null;
        }
        replyEditor.setEditable(pendingReplyEditable && !isTicketLocked);
    }

    if (devopsDescEditor) {
        devopsDescEditor.destroy();
        devopsDescEditor = null;
    }
    devopsDescEditor = setupRichEditorHelper('devopsDescEditor', 'devopsDescToolbar', 'devopsDescImageInput');
    if (devopsDescEditor && pendingDevOpsDescHtml !== null) {
        devopsDescEditor.commands.setContent(pendingDevOpsDescHtml);
        pendingDevOpsDescHtml = null;
    }

    if (devopsReproEditor) {
        devopsReproEditor.destroy();
        devopsReproEditor = null;
    }
    devopsReproEditor = setupRichEditorHelper('devopsReproEditor', 'devopsReproToolbar', 'devopsReproImageInput');
    if (devopsReproEditor && pendingDevOpsReproHtml !== null) {
        devopsReproEditor.commands.setContent(pendingDevOpsReproHtml);
        pendingDevOpsReproHtml = null;
    }
}

window.addEventListener('rooster-ready', () => {
    initRichEditors();
});

window.addEventListener('rooster-load-failed', () => {
    showToast('Failed to load rich text editor library. Please refresh the page.', true);
});

function updateReplyEditorToolbar() {
    updateRichEditorToolbar(replyEditor, 'replyEditorToolbar');
}

async function saveTicket() {
    if (isTicketLocked) return;
    if (!replyEditor) {
        showToast('Rich text editor is still loading. Please try again.', true);
        return;
    }

    await waitForPendingInlineUploads();
    const emailContent = replyEditor.getHTML();
    const assignedTo = document.getElementById('modal-assignment').value;

    try {
        const response = await fetch('/api/update_ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_number: currentTicketRow,
                ticket_id: currentTicketIdStr,
                ai_response: emailContent,
                assigned_to: assignedTo
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            showToast('✓ Draft saved successfully');
            loadTickets();
        } else {
            showToast(data.error || 'Failed to save ticket', true);
        }
    } catch (error) {
        console.error('Error saving draft:', error);
        showToast('Network error while saving draft', true);
    }
}

function showSendingOverlay() {
    let overlay = document.getElementById('sending-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'sending-overlay';
        overlay.innerHTML = `
            <div class="sending-overlay-content" style="background: var(--bg-card); padding: 2rem; border-radius: 12px; border: 1px solid var(--border-color); text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,0.3); max-width: 380px;">
                <div class="sending-spinner" style="width: 40px; height: 40px; border: 4px solid var(--border-color); border-top: 4px solid #3A5A24; border-radius: 50%; animation: spin 1s linear infinite; margin: 0 auto 1rem;"></div>
                <h3 style="font-size: 1.1rem; color: var(--text-primary); margin-bottom: 0.5rem;">Transmitting Message</h3>
                <p style="font-size: 0.85rem; color: var(--text-secondary); margin: 0;">Uploading inline assets and sending reply via Microsoft Graph...</p>
            </div>
        `;
        overlay.style.position = 'fixed';
        overlay.style.top = '0';
        overlay.style.left = '0';
        overlay.style.width = '100%';
        overlay.style.height = '100%';
        overlay.style.background = 'rgba(0,0,0,0.5)';
        overlay.style.display = 'none';
        overlay.style.alignItems = 'center';
        overlay.style.justifyContent = 'center';
        overlay.style.zIndex = '3000';
        document.body.appendChild(overlay);
    }
    overlay.style.display = 'flex';
}

function hideSendingOverlay() {
    const overlay = document.getElementById('sending-overlay');
    if (overlay) overlay.style.display = 'none';
}

// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Modern Outbound Email Attachments Logic with Deduplication and Lightbox - start
let emailPendingAttachments = [];
let clipboardScreenshotSeq = 0;

function isDuplicatePendingAttachment(list, file) {
    return list.some(a =>
        a.name === file.name &&
        Number(a.size || 0) === Number(file.size || 0) &&
        Number((a.file && a.file.lastModified) || 0) === Number(file.lastModified || 0)
    );
}

function normalizeClipboardAttachmentFile(rawBlob) {
    const rawName = (rawBlob && rawBlob.name ? rawBlob.name : '').trim();
    const isGeneric = !rawName || rawName === 'image.png' || rawName === 'blob';
    if (!isGeneric && rawBlob instanceof File) {
        return rawBlob;
    }
    clipboardScreenshotSeq += 1;
    const nowStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const ext = (rawBlob && rawBlob.type && rawBlob.type.startsWith('image/'))
        ? (rawBlob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0]
        : 'png';
    return new File([rawBlob], `screenshot_${nowStr}_${clipboardScreenshotSeq}.${ext}`, {
        type: (rawBlob && rawBlob.type) || 'image/png'
    });
}

function clearEmailPendingAttachments() {
    emailPendingAttachments.forEach(item => {
        if (item && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    emailPendingAttachments = [];
    renderEmailAttachmentPreviews();
}

function handleEmailFileSelect(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
        addEmailAttachment(files[i]);
    }
    e.target.value = '';
}

function addEmailAttachment(file) {
    if (!file) return;
    if (isDuplicatePendingAttachment(emailPendingAttachments, file)) {
        showToast(`"${file.name}" is already attached.`, true);
        return;
    }
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
    const previewUrl = URL.createObjectURL(file);
    emailPendingAttachments.push({
        file: file,
        name: file.name || 'attachment',
        size: file.size || 0,
        type: file.type || (isImage ? 'image/png' : 'application/octet-stream'),
        previewUrl: previewUrl
    });
    renderEmailAttachmentPreviews();
}

function removeEmailAttachment(index) {
    if (index >= 0 && index < emailPendingAttachments.length) {
        const item = emailPendingAttachments[index];
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        emailPendingAttachments.splice(index, 1);
        renderEmailAttachmentPreviews();
    }
}

function previewPendingAttachment(index, source = 'email') {
    const list = source === 'email' ? emailPendingAttachments : devopsPendingAttachments;
    if (index < 0 || index >= list.length) return;
    const att = list[index];
    if (!att) return;

    const previewModal = document.getElementById('previewModal');
    const previewTitle = document.getElementById('previewTitle');
    const previewBody = document.getElementById('previewBody');
    const btnDownloadPreview = document.getElementById('btnDownloadPreview');
    if (!previewModal || !previewBody) return;

    previewTitle.textContent = att.name;
    previewModal.classList.add('active');

    btnDownloadPreview.onclick = (e) => {
        e.stopPropagation();
        if (att.file) {
            const a = document.createElement('a');
            a.href = att.previewUrl || URL.createObjectURL(att.file);
            a.download = att.name;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        }
    };

    const isImage = att.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(att.name);
    const isPDF = att.type === 'application/pdf' || att.name.toLowerCase().endsWith('.pdf');

    if (isImage && att.previewUrl) {
        previewBody.innerHTML = `<img src="${att.previewUrl}" alt="${escapeHtml(att.name)}" style="max-width: 100%; max-height: 80vh; object-fit: contain;">`;
    } else if (isPDF && att.previewUrl) {
        previewBody.innerHTML = `<iframe src="${att.previewUrl}" style="border:none; width:100%; height:75vh;" title="PDF Preview"></iframe>`;
    } else {
        previewBody.innerHTML = `
            <div style="text-align: center; padding: 2rem; color: var(--text-primary);">
                <div style="font-size: 3rem; margin-bottom: 0.5rem;">📄</div>
                <h5>${escapeHtml(att.name)}</h5>
                <p style="color: var(--text-secondary); font-size: 0.9rem;">${formatFileSize(att.size)}</p>
                <p style="color: var(--text-secondary); font-size: 0.85rem;">Preview not available for this file type. Click download to view.</p>
            </div>
        `;
    }
}

function renderEmailAttachmentPreviews() {
    const container = document.getElementById('emailAttachmentPreviewList');
    if (!container) return;

    if (emailPendingAttachments.length === 0) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = emailPendingAttachments.map((att, idx) => {
        const isImage = att.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(att.name);
        const isVideo = att.type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(att.name);
        const isPDF = att.type === 'application/pdf' || att.name.toLowerCase().endsWith('.pdf');
        const isExcel = /\.(xlsx|xls|csv)$/i.test(att.name);
        const isDoc = /\.(docx|doc|txt)$/i.test(att.name);

        let icon = '📁';
        if (isVideo) icon = '🎬';
        else if (isPDF) icon = '📕';
        else if (isExcel) icon = '📊';
        else if (isDoc) icon = '📄';
        else if (isImage) icon = '🖼️';

        const previewEl = (isImage && att.previewUrl)
            ? `<img src="${att.previewUrl}" class="devops-tile-img" alt="${escapeHtml(att.name)}">`
            : `<div class="devops-tile-icon">${icon}</div>`;

        return `
            <div class="devops-tile-card">
                <div class="devops-tile-preview" onclick="previewPendingAttachment(${idx}, 'email')" style="cursor: pointer;" title="Click to view ${escapeHtml(att.name)}">
                    ${previewEl}
                </div>
                <div class="devops-tile-footer">
                    <div class="devops-tile-info">
                        <div class="devops-tile-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</div>
                        <div class="devops-tile-size">${formatFileSize(att.size)}</div>
                    </div>
                    <button type="button" class="devops-tile-remove" onclick="removeEmailAttachment(${idx})" title="Remove attachment">&times;</button>
                </div>
            </div>
        `;
    }).join('');
}

function populateEmailTicketChips(messages) {
    const chipsWrapper = document.getElementById('emailTicketAttachmentChips');
    const container = document.getElementById('emailTicketChipsContainer');
    if (!chipsWrapper || !container) return;

    const allAttachments = [];

    (messages || []).forEach(msg => {
        if (msg.attachments) {
            let atts = msg.attachments;
            if (typeof atts === 'string') {
                try { atts = JSON.parse(atts); } catch(e) { atts = []; }
            }
            if (Array.isArray(atts)) {
                atts.forEach(a => {
                    const name = a.name || a.filename || 'attachment';
                    const cType = a.content_type || a.contentType || '';
                    if (!allAttachments.some(existing => existing.name === name)) {
                        allAttachments.push({ ...a, msgId: msg.message_id || msg.id, name: name, contentType: cType });
                    }
                });
            }
        }
    });

    if (allAttachments.length === 0) {
        chipsWrapper.classList.add('d-none');
        container.innerHTML = '';
        return;
    }

    chipsWrapper.classList.remove('d-none');
    container.innerHTML = allAttachments.map((att, idx) => `
        <button type="button" class="devops-ticket-chip" data-idx="${idx}" title="Attach ${escapeHtml(att.name)} to reply">
            <span>📎 ${escapeHtml(att.name)}</span>
            <i class="fa fa-plus ms-1" style="font-size: 0.65rem;"></i>
        </button>
    `).join('');

    container.querySelectorAll('.devops-ticket-chip').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const idx = parseInt(btn.getAttribute('data-idx'), 10);
            const att = allAttachments[idx];
            if (att) {
                importTicketAttachmentToEmail(
                    att.name,
                    encodeURIComponent(att.msgId || ''),
                    encodeURIComponent(att.id || ''),
                    att.contentType || ''
                );
            }
        });
    });
}

async function importTicketAttachmentToEmail(filename, msgId, attId, contentType) {
    if (!msgId || !attId) return;
    try {
        const downloadUrl = `/api/view_attachment?message_id=${msgId}&attachment_id=${attId}&filename=${encodeURIComponent(filename)}&content_type=${encodeURIComponent(contentType || '')}`;
        const resp = await fetch(downloadUrl);
        if (resp.ok) {
            const blob = await resp.blob();
            const isImg = (contentType && contentType.startsWith('image/')) || /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(filename);
            const mimeType = (blob.type && blob.type !== 'application/octet-stream') ? blob.type : (contentType || (isImg ? 'image/png' : 'application/octet-stream'));
            const file = new File([blob], filename, { type: mimeType });
            if (isDuplicatePendingAttachment(emailPendingAttachments, file)) {
                showToast(`"${filename}" is already attached.`, true);
                return;
            }
            addEmailAttachment(file);
            showToast(`Attached ${filename}`, false);
        } else {
            showToast(`Could not download ${filename}`, true);
        }
    } catch(err) {
        console.error('Error importing ticket attachment:', err);
    }
}
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Modern Outbound Email Attachments Logic with Deduplication and Lightbox - end
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Modern Outbound Email Attachments Logic - end

// Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Strict duplicate send protection in sendToCustomer - start
let isSendingEmail = false;

function closeStopTimerModal() {
    const modal = document.getElementById('stopTimerModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
}

async function confirmSendWithTimerDecision(shouldStopTimer) {
    closeStopTimerModal();
    if (shouldStopTimer) {
        await saveTicketAssignment('co_worker_time_limit', null);
        showToast('Timer stopped', false);
    }
    proceedWithSendToCustomer();
}

async function sendToCustomer(bypassDomainSafety = false) {
    if (isTicketLocked || isSendingEmail) return;

    // Automatically commit any uncommitted text typed into bubble inputs
    if (typeof tagInputs === 'object' && tagInputs) {
        Object.values(tagInputs).forEach(t => t && typeof t.commitPendingInput === 'function' && t.commitPendingInput());
    }

    const emailContent = replyEditor ? replyEditor.getHTML() : '';
    const sendTo = document.getElementById('emailTo') ? document.getElementById('emailTo').value : '';

    const editorEl = replyEditor && replyEditor.element;
    const hasRichMedia = Boolean(editorEl && editorEl.querySelector('img, table, hr'));
    const plainText = editorEl ? editorEl.textContent.replace(/\u00a0/g, ' ').trim() : '';
    const isEditorEmpty = !emailContent || (!plainText && !hasRichMedia);
    if (isEditorEmpty) {
        alert('Please write a reply response before sending.');
        return;
    }

    if (!sendTo) {
        alert('Recipient email is missing.');
        return;
    }

    // Safety Audit on To, CC, and BCC against Customer Group Domains
    if (!bypassDomainSafety) {
        const audit = auditRecipientDomainsSafety();
        if (!audit.isSafe) {
            showDomainSafetyModal(audit);
            return;
        }
    }

    // Check if there is an active co_worker_time_limit on this ticket
    const timelimitInput = document.getElementById('modal-coworker-timelimit');
    const hasActiveTimer = timelimitInput && (timelimitInput.dataset.activeDeadline || timelimitInput.value.trim());

    if (hasActiveTimer) {
        const modal = document.getElementById('stopTimerModal');
        const textEl = document.getElementById('stopTimerModalDeadlineText');
        if (modal && textEl) {
            textEl.textContent = timelimitInput.value.trim() || 'Active Deadline';
            modal.classList.add('active');
            modal.style.display = 'flex';
            return;
        }
    }

    proceedWithSendToCustomer();
}

async function proceedWithSendToCustomer(forceNewEmail = false) {
    if (isTicketLocked || isSendingEmail) return;

    isSendingEmail = true;
    const btnSend = document.getElementById('btnSend');
    if (btnSend) btnSend.disabled = true;

    showSendingOverlay();

    try {
        await waitForPendingInlineUploads();

        const emailContent = replyEditor ? replyEditor.getHTML() : '';
        const assignedTo = document.getElementById('modal-assignment').value;
        const sendTo = document.getElementById('emailTo').value;

        const formData = new FormData();
        formData.append('ticket_id', currentTicketIdStr);
        formData.append('ai_response', emailContent);
        formData.append('assigned_to', assignedTo);
        formData.append('send_to', sendTo);
        formData.append('cc', document.getElementById('emailCC') ? document.getElementById('emailCC').value : '');
        formData.append('bcc', document.getElementById('emailBCC') ? document.getElementById('emailBCC').value : '');
        formData.append('force_new_email', forceNewEmail ? 'true' : 'false');
        if (selectedReplyMessageId && !String(selectedReplyMessageId).startsWith('sent_')) {
            formData.append('parent_message_id', selectedReplyMessageId);
        }

        emailPendingAttachments.forEach((att, index) => {
            formData.append(`attachment_${index}`, att.file);
        });
        formData.append('attachment_count', emailPendingAttachments.length);

        const response = await fetch('/api/send_to_customer', {
            method: 'POST',
            body: formData
        });

        const data = await response.json();

        // Check if user confirmation is required (friendly inline banner, NO popup)
        if (data && data.requires_confirmation) {
            showNewEmailConfirmation(data.message);
            return;
        }

        if (!response.ok) {
            alert(data.error || 'Failed to send email.');
            return;
        }

        dismissNewEmailConfirmation();
        showToast('Email sent successfully! Ticket remains open.', false);
        clearEmailPendingAttachments();
        selectedReplyMessageId = null;
        loadTickets();
        
        // Refresh conversation thread in modal
        if (currentTicketIdStr) {
            const res = await fetch(`/api/ticket_messages/${currentTicketIdStr}`);
            if (res.ok) {
                const d = await res.json();
                renderThread(d.messages || [], d.default_reply_message_id);
                populateEmailTicketChips(d.messages || []);
            }
        }
    } catch (error) {
        console.error('Error sending email:', error);
        alert('Error sending email. Please try again.');
    } finally {
        isSendingEmail = false;
        if (btnSend) btnSend.disabled = false;
        hideSendingOverlay();
    }
}

function showNewEmailConfirmation(message) {
    const banner = document.getElementById('newEmailConfirmationBanner');
    const msgEl = document.getElementById('newEmailConfirmationMsg');
    if (msgEl && message) {
        msgEl.textContent = message;
    }
    if (banner) {
        banner.classList.remove('d-none');
        banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

function dismissNewEmailConfirmation() {
    const banner = document.getElementById('newEmailConfirmationBanner');
    if (banner) {
        banner.classList.add('d-none');
    }
}

async function confirmSendAsNewEmail() {
    dismissNewEmailConfirmation();
    await proceedWithSendToCustomer(true);
}
// Bilal Khan (01/09/2026) Issue No  Sheet_Name  - Strict duplicate send protection in sendToCustomer - end

// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Azure DevOps Floating Dropdown Menu Logic - start
let currentLinkedDevOpsItems = [];

function toggleDevOpsDropdown(e, forceState = null) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    const menu = document.getElementById('devopsDropdownMenu');
    if (!menu) return;
    if (forceState !== null) {
        menu.classList.toggle('d-none', !forceState);
    } else {
        menu.classList.toggle('d-none');
    }
}

// Close dropdown when clicking outside
document.addEventListener('click', (e) => {
    const wrapper = document.querySelector('.devops-dropdown-wrapper');
    if (wrapper && !wrapper.contains(e.target)) {
        const menu = document.getElementById('devopsDropdownMenu');
        if (menu && !menu.classList.contains('d-none')) {
            menu.classList.add('d-none');
        }
    }
});

function toggleDevOpsSection(forceOpen = false) {
    toggleDevOpsDropdown(null, forceOpen ? true : null);
}

function toggleDevOpsLinkInput() {
    const row = document.getElementById('devopsLinkRow');
    if (row) {
        row.classList.toggle('d-none');
        if (!row.classList.contains('d-none')) {
            const input = document.getElementById('devopsLinkIdInput');
            if (input) input.focus();
        }
    }
}

async function loadLinkedDevOpsItems(ticketId) {
    if (!ticketId) return;
    const listContainer = document.getElementById('devopsItemsList');
    const badge = document.getElementById('devopsCountBadge');
    const headerBadge = document.getElementById('headerDevOpsBadge');
    const refreshIcon = document.getElementById('devopsRefreshIcon');
    const unlinkHeaderBtn = document.getElementById('devopsUnlinkHeaderBtn');
    if (refreshIcon) refreshIcon.classList.add('fa-spin');

    try {
        const resp = await fetch(`/api/devops/linked/${encodeURIComponent(ticketId)}`);
        if (resp.ok) {
            const data = await resp.json();
            const items = data.work_items || [];
            currentLinkedDevOpsItems = items;
            const count = items.length;
            if (badge) badge.textContent = count;
            if (headerBadge) headerBadge.textContent = count;

            // Show 3 buttons (Create New, Link, Unlink) when count > 0; 2 buttons when count == 0
            if (unlinkHeaderBtn) {
                if (count > 0) {
                    unlinkHeaderBtn.classList.remove('d-none');
                } else {
                    unlinkHeaderBtn.classList.add('d-none');
                }
            }

            renderDevOpsCards(items, data.configured);
        } else {
            if (listContainer) listContainer.innerHTML = '<div class="devops-empty-state text-danger">Failed to fetch DevOps items</div>';
        }
    } catch (err) {
        console.error('Error fetching DevOps items:', err);
        if (listContainer) listContainer.innerHTML = '<div class="devops-empty-state text-danger">Network error connecting to Azure DevOps</div>';
    } finally {
        if (refreshIcon) refreshIcon.classList.remove('fa-spin');
    }
}

function renderDevOpsCards(items, configured) {
    const listContainer = document.getElementById('devopsItemsList');
    if (!listContainer) return;

    if (!items || items.length === 0) {
        listContainer.innerHTML = `
            <div class="devops-zero-page">
                <div class="devops-zero-icon">📋</div>
                <div class="devops-zero-title">No Azure DevOps Work Items Linked</div>
                <div class="devops-zero-desc">
                    ${configured ? 'Link an existing Azure DevOps work item or create a new one directly for this ticket.' : 'Azure DevOps is not configured in .env.'}
                </div>
                <div class="devops-zero-actions">
                    <button type="button" class="btn btn-sm btn-primary" onclick="openDevOpsCreateDrawer(this)">
                        <i class="fa fa-plus"></i> Create New
                    </button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" onclick="toggleDevOpsLinkInput()">
                        <i class="fa fa-link"></i> Link Ticket
                    </button>
                </div>
            </div>
        `;
        return;
    }

    let html = '';
    items.forEach(item => {
        const typeIcon = item.type === 'Bug' ? '🪲' : (item.type === 'User Story' ? '📖' : '📋');
        const stateClass = `devops-state-${(item.state || 'new').toLowerCase().replace(/\s+/g, '')}`;
        const tagsHtml = (item.tags || []).map(t => `<span class="devops-tag-pill">🏷️ ${escapeHtml(t)}</span>`).join('');

        html += `
            <div class="devops-card">
                <div class="devops-card-title-row">
                    <div class="devops-card-title">${escapeHtml(item.title)}</div>
                    <button type="button" class="devops-card-unlink-btn" onclick="unlinkDevOpsItem(${item.id})" title="Unlink Work Item #${item.id}">✕</button>
                </div>
                <div class="devops-card-meta">
                    <span class="devops-badge devops-badge-id">#${item.id}</span>
                    <span class="devops-badge devops-badge-type">${typeIcon} ${escapeHtml(item.type)}</span>
                    <span>👤 ${escapeHtml(item.assigned_to)}</span>
                    <span class="devops-state-pill ${stateClass}">${escapeHtml(item.state)}</span>
                </div>
                ${tagsHtml ? `<div class="devops-card-tags">${tagsHtml}</div>` : ''}
                <div class="devops-card-actions">
                    <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="devops-open-link" onclick="event.stopPropagation()">
                        <span>Open in Azure DevOps</span> ↗
                    </a>
                </div>
            </div>
        `;
    });

    listContainer.innerHTML = html;
}

async function promptUnlinkDevOpsItem() {
    if (!currentLinkedDevOpsItems || currentLinkedDevOpsItems.length === 0) {
        showToast('No linked items to unlink', true);
        return;
    }

    if (currentLinkedDevOpsItems.length === 1) {
        const item = currentLinkedDevOpsItems[0];
        unlinkDevOpsItem(item.id);
        return;
    }

    const idStr = prompt(`Enter the Work Item #ID to unlink (Available: ${currentLinkedDevOpsItems.map(i => '#' + i.id).join(', ')}):`);
    if (idStr && idStr.trim()) {
        const cleanId = idStr.replace('#', '').trim();
        unlinkDevOpsItem(cleanId);
    }
}
// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Azure DevOps Zero Page & Dynamic 2/3 Action Buttons - end

async function submitDevOpsLink() {
    const input = document.getElementById('devopsLinkIdInput');
    if (!input || !input.value.trim() || !currentTicketIdStr) return;

    const rawId = input.value.trim();
    try {
        const resp = await fetch('/api/devops/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                work_item_id: rawId
            })
        });

        const data = await resp.json();
        if (resp.ok && data.success) {
            showToast(`Linked Work Item #${rawId}`, false);
            input.value = '';
            toggleDevOpsLinkInput();
            loadLinkedDevOpsItems(currentTicketIdStr);
        } else {
            alert(data.error || 'Failed to link work item');
        }
    } catch (err) {
        console.error('Error linking DevOps item:', err);
        alert('Network error while linking work item');
    }
}

async function unlinkDevOpsItem(workItemId) {
    if (!confirm(`Are you sure you want to unlink Work Item #${workItemId} from this ticket?`)) return;
    if (!currentTicketIdStr) return;

    try {
        const resp = await fetch('/api/devops/unlink', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ticket_id: currentTicketIdStr,
                work_item_id: workItemId
            })
        });

        if (resp.ok) {
            showToast(`Unlinked Work Item #${workItemId}`, false);
            loadLinkedDevOpsItems(currentTicketIdStr);
        } else {
            const data = await resp.json();
            alert(data.error || 'Failed to unlink work item');
        }
    } catch (err) {
        console.error('Error unlinking DevOps item:', err);
        alert('Network error while unlinking work item');
    }
}

// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - DevOps Media Attachments & Inline Image Resizer Logic - start
let devopsPendingAttachments = [];
let activeEditorImage = null;

function handleDevOpsFileSelect(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
        addDevOpsAttachment(files[i]);
    }
    e.target.value = '';
}

function clearDevOpsPendingAttachments() {
    devopsPendingAttachments.forEach(item => {
        if (item && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    devopsPendingAttachments = [];
    renderDevOpsAttachmentPreviews();
}

function addDevOpsAttachment(file, uploadedUrl = null) {
    if (!file) return;
    if (isDuplicatePendingAttachment(devopsPendingAttachments, file)) {
        showToast(`"${file.name}" is already attached.`, true);
        return;
    }
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
    const previewUrl = URL.createObjectURL(file);
    devopsPendingAttachments.push({
        file: file,
        name: file.name || 'attachment.png',
        size: file.size || 0,
        type: file.type || (isImage ? 'image/png' : 'application/octet-stream'),
        previewUrl: previewUrl,
        uploadedUrl: uploadedUrl
    });
    renderDevOpsAttachmentPreviews();
}

function removeDevOpsAttachment(index) {
    if (index >= 0 && index < devopsPendingAttachments.length) {
        const item = devopsPendingAttachments[index];
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        devopsPendingAttachments.splice(index, 1);
        renderDevOpsAttachmentPreviews();
    }
}

function renderDevOpsAttachmentPreviews() {
    const container = document.getElementById('devopsAttachmentPreviewList');
    if (!container) return;

    if (devopsPendingAttachments.length === 0) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = devopsPendingAttachments.map((att, idx) => {
        const isImage = att.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(att.name);
        const isVideo = att.type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(att.name);
        const isPDF = att.type === 'application/pdf' || att.name.toLowerCase().endsWith('.pdf');
        const isExcel = /\.(xlsx|xls|csv)$/i.test(att.name);
        const isDoc = /\.(docx|doc|txt)$/i.test(att.name);

        let icon = '📁';
        if (isVideo) icon = '🎬';
        else if (isPDF) icon = '📕';
        else if (isExcel) icon = '📊';
        else if (isDoc) icon = '📄';
        else if (isImage) icon = '🖼️';

        const previewEl = (isImage && att.previewUrl)
            ? `<img src="${att.previewUrl}" class="devops-tile-img" alt="${escapeHtml(att.name)}">`
            : `<div class="devops-tile-icon">${icon}</div>`;

        return `
            <div class="devops-tile-card">
                <div class="devops-tile-preview" onclick="previewPendingAttachment(${idx}, 'devops')" style="cursor: pointer;" title="Click to view ${escapeHtml(att.name)}">
                    ${previewEl}
                </div>
                <div class="devops-tile-footer">
                    <div class="devops-tile-info">
                        <div class="devops-tile-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</div>
                        <div class="devops-tile-size">${formatFileSize(att.size)}</div>
                    </div>
                    <button type="button" class="devops-tile-remove" onclick="removeDevOpsAttachment(${idx})" title="Remove attachment">&times;</button>
                </div>
            </div>
        `;
    }).join('');
}

let currentDevOpsAvailableAttachments = [];

function populateDevOpsTicketChips() {
    const chipsWrapper = document.getElementById('devopsTicketAttachmentChips');
    const container = document.getElementById('devopsTicketChipsContainer');
    if (!chipsWrapper || !container) return;

    const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
    const messages = (activeTicket && activeTicket.messages) || window.currentTicketMessages || [];
    const allAttachments = [];

    messages.forEach(msg => {
        if (msg.attachments) {
            let atts = msg.attachments;
            if (typeof atts === 'string') {
                try { atts = JSON.parse(atts); } catch(e) { atts = []; }
            }
            if (Array.isArray(atts)) {
                atts.forEach(a => {
                    const name = a.name || a.filename || 'attachment';
                    const cType = a.content_type || a.contentType || '';
                    if (!allAttachments.some(existing => existing.name === name)) {
                        allAttachments.push({ ...a, msgId: msg.message_id || msg.id, name: name, contentType: cType });
                    }
                });
            }
        }
    });

    currentDevOpsAvailableAttachments = allAttachments;

    if (allAttachments.length === 0) {
        chipsWrapper.classList.add('d-none');
        container.innerHTML = '';
        return;
    }

    chipsWrapper.classList.remove('d-none');
    container.innerHTML = allAttachments.map((att, idx) => `
        <button type="button" class="devops-ticket-chip" data-idx="${idx}" title="Attach ${escapeHtml(att.name)} to Azure DevOps">
            <span>📎 ${escapeHtml(att.name)}</span>
            <i class="fa fa-plus ms-1" style="font-size: 0.65rem;"></i>
        </button>
    `).join('');

    container.querySelectorAll('.devops-ticket-chip').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const idx = parseInt(btn.getAttribute('data-idx'), 10);
            const att = currentDevOpsAvailableAttachments[idx];
            if (att) {
                importTicketAttachmentToDevOps(att.name, att.msgId, att.id, att.contentType);
            }
        });
    });
}

async function importTicketAttachmentToDevOps(filename, msgId, attId, contentType) {
    if (!msgId || !attId) return;
    try {
        const downloadUrl = `/api/view_attachment?message_id=${msgId}&attachment_id=${attId}&filename=${encodeURIComponent(filename)}&content_type=${encodeURIComponent(contentType || '')}`;
        const resp = await fetch(downloadUrl);
        if (resp.ok) {
            const blob = await resp.blob();
            const isImg = (contentType && contentType.startsWith('image/')) || /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(filename);
            const mimeType = (blob.type && blob.type !== 'application/octet-stream') ? blob.type : (contentType || (isImg ? 'image/png' : 'application/octet-stream'));
            const file = new File([blob], filename, { type: mimeType });
            if (isDuplicatePendingAttachment(devopsPendingAttachments, file)) {
                showToast(`"${filename}" is already attached.`, true);
                return;
            }
            addDevOpsAttachment(file);
            showToast(`Attached ${filename}`, false);
        } else {
            showToast(`Could not download ${filename}`, true);
        }
    } catch(err) {
        console.error('Error importing ticket attachment:', err);
    }
}

// Global Paste & Drag/Drop listener for DevOps Drawer
document.addEventListener('DOMContentLoaded', () => {
    if (window.RoosterModules && !replyEditor) {
        initRichEditors();
    }

    // 1. Drag & Drop on DevOps Drawer Dropzone
    const dropzone = document.getElementById('devopsAttachmentDropzone');
    if (dropzone) {
        ['dragenter', 'dragover'].forEach(eventName => {
            dropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.add('dragover');
            });
        });

        ['dragleave', 'drop'].forEach(eventName => {
            dropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.remove('dragover');
            });
        });

        dropzone.addEventListener('drop', (e) => {
            const dt = e.dataTransfer;
            const files = dt ? dt.files : null;
            if (files && files.length > 0) {
                for (let i = 0; i < files.length; i++) {
                    addDevOpsAttachment(files[i]);
                }
            }
        });
    }

    // 1b. Drag & Drop on Email Composer Dropzone
    const emailDropzone = document.getElementById('emailAttachmentDropzone');
    if (emailDropzone) {
        ['dragenter', 'dragover'].forEach(eventName => {
            emailDropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                emailDropzone.classList.add('dragover');
            });
        });

        ['dragleave', 'drop'].forEach(eventName => {
            emailDropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                emailDropzone.classList.remove('dragover');
            });
        });

        emailDropzone.addEventListener('drop', (e) => {
            const dt = e.dataTransfer;
            const files = dt ? dt.files : null;
            if (files && files.length > 0) {
                for (let i = 0; i < files.length; i++) {
                    addEmailAttachment(files[i]);
                }
            }
        });
    }

    // Global Clipboard Paste Listener for Attachments (Ctrl+V) - Excludes Rich Text Editors to prevent duplication
    window.addEventListener('paste', (e) => {
        const drawer = document.getElementById('devopsCreateDrawer');
        const isDevOpsOpen = Boolean(drawer && drawer.classList.contains('open'));
        const ticketModal = document.getElementById('ticketModal');
        const isTicketOpen = Boolean(ticketModal && ticketModal.classList.contains('active'));

        if (!isDevOpsOpen && !isTicketOpen) return;

        // If user is pasting inside an active contenteditable rich editor or text input, let it handle inline pasting
        const target = e.target;
        if (target && (
            target.closest('.rich-editor-surface') ||
            target.closest('.rich-editor-wrapper') ||
            target.isContentEditable ||
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA'
        )) {
            return;
        }

        const imageFiles = extractClipboardImageFiles(e.clipboardData || window.clipboardData);
        if (imageFiles.length === 0) return;

        const normalizedFiles = imageFiles.map(normalizeClipboardAttachmentFile);

        if (isDevOpsOpen && (!target || !target.closest('.email-composer'))) {
            normalizedFiles.forEach(file => addDevOpsAttachment(file));
            showToast(`📷 ${normalizedFiles.length > 1 ? `${normalizedFiles.length} screenshots` : 'Screenshot'} attached to work item files`, false);
            e.preventDefault();
        } else if (isTicketOpen && target && target.closest('.email-composer')) {
            normalizedFiles.forEach(file => addEmailAttachment(file));
            showToast(`${normalizedFiles.length > 1 ? `${normalizedFiles.length} screenshots` : 'Screenshot'} attached to outbound email`, false);
            e.preventDefault();
        }
    });

    // 3. Setup Draggable Left Resize Handle for DevOps Drawer
    setupDevOpsDrawerResizer();

    // Rich Editor Image Interaction Click Handler
    const imageToolbar = document.getElementById('editorImageToolbar');
    if (imageToolbar && imageToolbar.parentElement !== document.body) {
        document.body.appendChild(imageToolbar);
    }

    document.addEventListener('click', (e) => {
        const toolbar = document.getElementById('editorImageToolbar');
        if (!toolbar) return;

        const editorContainer = e.target && e.target.closest ? e.target.closest('.rich-editor-surface') : null;
        const clickedImg = editorContainer
            ? (e.target.tagName === 'IMG'
                ? e.target
                : (e.target.closest('span') ? e.target.closest('span').querySelector('img') : null))
            : null;

        if (clickedImg) {
            const img = clickedImg;
            activeEditorImage = img;
            activeEditorWrapper = editorContainer._editorWrapper || null;
            
            document.querySelectorAll('.rich-editor-surface img.editor-image-active').forEach(el => el.classList.remove('editor-image-active'));
            img.classList.add('editor-image-active');

            const rect = img.getBoundingClientRect();
            const clampedLeft = Math.max(120, Math.min(window.innerWidth - 120, rect.left + (rect.width / 2)));
            const topPos = Math.max(48, rect.top - 10);
            toolbar.style.top = `${topPos}px`;
            toolbar.style.left = `${clampedLeft}px`;
            toolbar.classList.remove('d-none');
            
            const curWidth = img.style.width || '100%';
            toolbar.querySelectorAll('.editor-img-btn[data-width]').forEach(btn => {
                btn.classList.toggle('active', btn.getAttribute('data-width') === curWidth);
            });
        } else if (!e.target.closest('#editorImageToolbar')) {
            hideEditorImageToolbar();
        }
    });
});

// Draggable Sidebar Drawer Resizer
function setupDevOpsDrawerResizer() {
    const resizer = document.getElementById('devopsDrawerResizer');
    const drawer = document.getElementById('devopsCreateDrawer');
    if (!resizer || !drawer) return;

    let isDragging = false;

    resizer.addEventListener('mousedown', (e) => {
        isDragging = true;
        resizer.classList.add('is-resizing');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'ew-resize';
        e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        const viewportWidth = window.innerWidth;
        let newWidth = viewportWidth - e.clientX;
        const minWidth = 440;
        const maxWidth = Math.floor(viewportWidth * 0.92);

        if (newWidth < minWidth) newWidth = minWidth;
        if (newWidth > maxWidth) newWidth = maxWidth;

        drawer.style.width = `${newWidth}px`;
        localStorage.setItem('devopsDrawerWidth', newWidth);
    });

    window.addEventListener('mouseup', () => {
        if (isDragging) {
            isDragging = false;
            resizer.classList.remove('is-resizing');
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
        }
    });
}

function hideEditorImageToolbar() {
    const toolbar = document.getElementById('editorImageToolbar');
    if (toolbar) toolbar.classList.add('d-none');
    if (activeEditorImage) {
        activeEditorImage.classList.remove('editor-image-active');
        activeEditorImage = null;
    }
    activeEditorWrapper = null;
}

function mutateActiveImageInModel(mutator, changeSource = 'Format') {
    if (!activeEditorImage || !activeEditorWrapper || !activeEditorWrapper.rooster) return false;
    if (typeof activeEditorWrapper.rooster.formatContentModel !== 'function') return false;
    const targetEl = activeEditorImage;
    const targetSrc = targetEl.getAttribute('src') || targetEl.src || '';
    let matchedByEl = false;
    let fallbackMatch = null;
    let updated = false;

    activeEditorWrapper.rooster.formatContentModel((model) => {
        walkContentModelGroup(model, {
            onImage: (seg, block, sIdx) => {
                if (seg.cachedElement === targetEl) {
                    matchedByEl = true;
                    updated = mutator(seg, block, sIdx) !== false;
                } else if (!fallbackMatch && seg.src === targetSrc) {
                    fallbackMatch = { seg, block, sIdx };
                }
            }
        });
        if (!matchedByEl && fallbackMatch) {
            updated = mutator(fallbackMatch.seg, fallbackMatch.block, fallbackMatch.sIdx) !== false;
        }
        return updated;
    }, { changeSource });

    return updated;
}

// Inline Image Resizing & Alignment Toolbar Actions
function setEditorImageWidth(width) {
    if (!activeEditorImage) return;
    const modelUpdated = mutateActiveImageInModel((seg) => {
        seg.format = seg.format || {};
        if (width === 'auto') {
            seg.format.width = 'auto';
            seg.format.maxWidth = '100%';
            seg.format.height = undefined;
        } else {
            seg.format.width = width;
            seg.format.maxWidth = '100%';
            seg.format.height = 'auto';
        }
        return true;
    }, 'Format');

    if (width === 'auto') {
        activeEditorImage.style.width = 'auto';
        activeEditorImage.style.maxWidth = '100%';
    } else {
        activeEditorImage.style.width = width;
        activeEditorImage.style.maxWidth = '100%';
        activeEditorImage.style.height = 'auto';
    }
    if (!modelUpdated && activeEditorWrapper && activeEditorWrapper.rooster && typeof activeEditorWrapper.rooster.triggerContentChangedEvent === 'function') {
        activeEditorWrapper.rooster.triggerContentChangedEvent('Format');
    }

    const toolbar = document.getElementById('editorImageToolbar');
    if (toolbar) {
        toolbar.querySelectorAll('.editor-img-btn[data-width]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-width') === width);
        });
        const rect = activeEditorImage.getBoundingClientRect();
        const clampedLeft = Math.max(120, Math.min(window.innerWidth - 120, rect.left + (rect.width / 2)));
        const topPos = Math.max(48, rect.top - 10);
        toolbar.style.top = `${topPos}px`;
        toolbar.style.left = `${clampedLeft}px`;
    }
}

function setEditorImageAlign(align) {
    if (!activeEditorImage) return;
    const marginLeft = (align === 'center' || align === 'right') ? 'auto' : '0';
    const marginRight = (align === 'center' || align === 'left') ? 'auto' : '0';

    const modelUpdated = mutateActiveImageInModel((seg) => {
        seg.format = seg.format || {};
        seg.format.display = 'block';
        seg.format.marginLeft = marginLeft;
        seg.format.marginRight = marginRight;
        return true;
    }, 'Format');

    activeEditorImage.style.display = 'block';
    activeEditorImage.style.marginLeft = marginLeft;
    activeEditorImage.style.marginRight = marginRight;

    if (!modelUpdated && activeEditorWrapper && activeEditorWrapper.rooster && typeof activeEditorWrapper.rooster.triggerContentChangedEvent === 'function') {
        activeEditorWrapper.rooster.triggerContentChangedEvent('Format');
    }
}

function deleteActiveEditorImage() {
    if (!activeEditorImage) return;
    const wrapper = activeEditorWrapper;
    const targetImg = activeEditorImage;
    const modelDeleted = mutateActiveImageInModel((_seg, block, sIdx) => {
        if (block && Array.isArray(block.segments) && sIdx >= 0) {
            block.segments.splice(sIdx, 1);
            return true;
        }
        return false;
    }, 'Format');

    if (!modelDeleted) {
        targetImg.remove();
        if (wrapper && wrapper.rooster && typeof wrapper.rooster.triggerContentChangedEvent === 'function') {
            wrapper.rooster.triggerContentChangedEvent('Format');
        }
    }
    hideEditorImageToolbar();
    showToast('Image removed', false);
}
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - DevOps Media Attachments & Inline Image Resizer Logic - end

// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Standardized DevOps Create Drawer Opening and Dropdown Closing - start
async function openDevOpsCreateDrawer(btn = null) {
    // 1. Always close the DevOps dropdown menu immediately
    toggleDevOpsDropdown(null, false);

    const drawer = document.getElementById('devopsCreateDrawer');
    if (!drawer) return;

    // 2. Immediate Button Visual Feedback
    let origBtnContent = '';
    if (btn) {
        origBtnContent = btn.innerHTML;
        btn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> Opening...';
        btn.disabled = true;
    }

    // 3. Restore user preferred drawer width if previously resized
    const savedWidth = localStorage.getItem('devopsDrawerWidth');
    if (savedWidth) {
        drawer.style.width = `${savedWidth}px`;
    }

    // 4. Pre-fill Title from ticket subject
    const subjectEl = document.getElementById('modal-subject');
    const titleInput = document.getElementById('devopsTitleInput');
    if (titleInput && subjectEl) {
        titleInput.value = subjectEl.textContent.trim();
    }

    // 5. Pre-fill Description into rich editor
    const activeTicket = currentTickets.find(t => t.id === currentTicketRow || t.ticket_id === currentTicketIdStr);
    const descHtml = activeTicket ? `
        <p><strong>Customer Reported:</strong></p>
        <p><strong>Ticket ID:</strong> ${escapeHtml(activeTicket.display_id || activeTicket.ticket_id)}<br>
        <strong>Customer:</strong> ${escapeHtml(activeTicket.customer_email || '')}<br>
        <strong>Subject:</strong> ${escapeHtml(activeTicket.subject || '')}</p>
        <p></p>
    ` : '';
    pendingDevOpsDescHtml = descHtml;
    pendingDevOpsReproHtml = '';
    if (devopsDescEditor) {
        devopsDescEditor.commands.setContent(descHtml);
        pendingDevOpsDescHtml = null;
    }
    if (devopsReproEditor) {
        devopsReproEditor.commands.setContent('');
        pendingDevOpsReproHtml = null;
    }

    // 6. Pre-fill Tags
    const tagsInput = document.getElementById('devopsTagsInput');
    if (tagsInput) {
        tagsInput.value = 'support, customer-reported';
    }

    // 7. Reset attachments
    clearDevOpsPendingAttachments();
    populateDevOpsTicketChips();

    // 8. Placeholders for Selects while loading
    const projSelect = document.getElementById('devopsProjectSelect');
    const userSelect = document.getElementById('devopsAssignedSelect');
    const iterSelect = document.getElementById('devopsIterationSelect');
    if (projSelect && !projSelect.value) projSelect.innerHTML = '<option value="">⏳ Loading projects...</option>';
    if (userSelect && !userSelect.value) userSelect.innerHTML = '<option value="">⏳ Loading team...</option>';
    if (iterSelect && !iterSelect.value) iterSelect.innerHTML = '<option value="">⏳ Loading sprints...</option>';

    // 9. INSTANT DRAWER OPENING (0ms perceived lag)
    onDevOpsTypeChange();
    drawer.classList.add('open');

    // 10. Fetch and populate Projects & Metadata asynchronously
    try {
        const pResp = await fetch('/api/devops/projects');
        if (pResp.ok) {
            const pData = await pResp.json();
            if (projSelect) {
                const projects = pData.projects || [];
                const defProj = pData.default_project || (projects[0] ? projects[0].name : '');
                
                if (projects.length > 0) {
                    projSelect.innerHTML = projects.map(p => 
                        `<option value="${escapeHtml(p.name)}" ${p.name === defProj ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
                    ).join('');
                } else if (defProj) {
                    projSelect.innerHTML = `<option value="${escapeHtml(defProj)}" selected>${escapeHtml(defProj)}</option>`;
                }
                await onDevOpsProjectChange(projSelect.value);
            }
        }
    } catch (e) {
        console.error('Failed to load DevOps projects:', e);
    } finally {
        if (btn) {
            btn.innerHTML = origBtnContent;
            btn.disabled = false;
        }
    }
}
// Bilal Khan (31/08/2026) Issue No  Sheet_Name  - Standardized DevOps Create Drawer Opening and Dropdown Closing - end

async function onDevOpsProjectChange(projectName) {
    const project = projectName || (document.getElementById('devopsProjectSelect') ? document.getElementById('devopsProjectSelect').value : '');
    let metaUrl = '/api/devops/meta';
    if (project) {
        metaUrl = `/api/devops/meta/${encodeURIComponent(project)}`;
    }

    try {
        const resp = await fetch(metaUrl);
        if (resp.ok) {
            const meta = await resp.json();
            
            // Types
            const typeSelect = document.getElementById('devopsTypeSelect');
            if (typeSelect && meta.work_item_types && meta.work_item_types.length > 0) {
                const curVal = typeSelect.value || 'Bug';
                typeSelect.innerHTML = meta.work_item_types.map(t => {
                    const icon = t === 'Bug' ? '🪲' : (t === 'User Story' ? '📖' : '📋');
                    return `<option value="${t}" ${t === curVal ? 'selected' : ''}>${icon} ${t}</option>`;
                }).join('');
            }

            // Users
            const userSelect = document.getElementById('devopsAssignedSelect');
            if (userSelect && meta.users) {
                userSelect.innerHTML = '<option value="">Unassigned</option>' + meta.users.map(u => 
                    `<option value="${escapeHtml(u.uniqueName || u.displayName)}">${escapeHtml(u.displayName)}</option>`
                ).join('');
            }

            // Area Paths
            const areaSelect = document.getElementById('devopsAreaSelect');
            if (areaSelect) {
                areaSelect.innerHTML = '<option value="">Default Area</option>' + (meta.area_paths || []).map(a => 
                    `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`
                ).join('');
            }

            // Iteration Paths (Auto-select active sprint as suggestive default)
            const iterSelect = document.getElementById('devopsIterationSelect');
            if (iterSelect) {
                const activeIter = meta.active_iteration || '';
                iterSelect.innerHTML = '<option value="">Default Iteration</option>' + (meta.iteration_paths || []).map(i => {
                    const isSelected = activeIter && (i === activeIter || i.endsWith('\\' + activeIter) || activeIter.endsWith('\\' + i));
                    return `<option value="${escapeHtml(i)}" ${isSelected ? 'selected' : ''}>${escapeHtml(i)}</option>`;
                }).join('');
            }
        }
    } catch (e) {
        console.error('Failed to load project metadata:', e);
    }
}

function closeDevOpsCreateDrawer() {
    const drawer = document.getElementById('devopsCreateDrawer');
    if (drawer) drawer.classList.remove('open');
    clearDevOpsPendingAttachments();
    pendingDevOpsDescHtml = null;
    pendingDevOpsReproHtml = null;
    if (devopsDescEditor) devopsDescEditor.commands.setContent('');
    if (devopsReproEditor) devopsReproEditor.commands.setContent('');
}

function onDevOpsTypeChange() {
    const typeSelect = document.getElementById('devopsTypeSelect');
    const bugFields = document.getElementById('devopsBugFields');
    if (!typeSelect || !bugFields) return;

    const isBug = typeSelect.value.toLowerCase() === 'bug';
    bugFields.style.display = isBug ? 'block' : 'none';
}

// Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Dynamic DevOps User Typeahead Autocomplete - start
let devopsUserSearchTimer = null;

async function onDevOpsUserSearch(query) {
    const suggestions = document.getElementById('devopsAssignedSuggestions');
    if (!suggestions) return;

    if (devopsUserSearchTimer) clearTimeout(devopsUserSearchTimer);

    devopsUserSearchTimer = setTimeout(async () => {
        try {
            const resp = await fetch(`/api/devops/users?q=${encodeURIComponent(query || '')}`);
            if (resp.ok) {
                const data = await resp.json();
                const users = data.users || [];
                
                let html = `
                    <div class="devops-user-suggestion p-2" style="cursor: pointer; border-bottom: 1px solid var(--border-color);" onmousedown="selectDevOpsAssignedUser('', 'Unassigned')">
                        <span class="text-muted small">👤 Unassigned</span>
                    </div>
                `;

                if (users.length > 0) {
                    html += users.map(u => {
                        const safeVal = (u.uniqueName || u.mailAddress || u.displayName || '').replace(/'/g, "\\'");
                        const safeDisplay = (u.displayName || u.uniqueName || '').replace(/'/g, "\\'");
                        const dispName = escapeHtml(u.displayName || u.uniqueName || '');
                        const email = escapeHtml(u.mailAddress || u.uniqueName || '');
                        return `
                            <div class="devops-user-suggestion p-2 d-flex flex-column" style="cursor: pointer; border-bottom: 1px solid var(--border-color);" onmousedown="selectDevOpsAssignedUser('${safeVal}', '${safeDisplay}')">
                                <span class="fw-bold small" style="color: var(--text-primary);">👤 ${dispName}</span>
                                <span class="text-muted" style="font-size: 0.72rem;">${email}</span>
                            </div>
                        `;
                    }).join('');
                } else if (query) {
                    html += `<div class="p-2 text-muted small">No matching team members found</div>`;
                }

                suggestions.innerHTML = html;
                suggestions.style.display = 'block';
                suggestions.classList.remove('d-none');
            }
        } catch (e) {
            console.error('Error searching DevOps users:', e);
        }
    }, 120);
}

function selectDevOpsAssignedUser(val, display) {
    const input = document.getElementById('devopsAssignedInput');
    const hiddenVal = document.getElementById('devopsAssignedValue');
    const suggestions = document.getElementById('devopsAssignedSuggestions');

    if (input) input.value = (display === 'Unassigned' || !display) ? '' : display;
    if (hiddenVal) hiddenVal.value = val;
    if (suggestions) {
        suggestions.style.display = 'none';
        suggestions.classList.add('d-none');
    }
}

// Close DevOps user suggestions when clicking outside
document.addEventListener('click', (e) => {
    const input = document.getElementById('devopsAssignedInput');
    const suggestions = document.getElementById('devopsAssignedSuggestions');
    if (suggestions && input && !input.contains(e.target) && !suggestions.contains(e.target)) {
        suggestions.style.display = 'none';
        suggestions.classList.add('d-none');
    }
});
// Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Dynamic DevOps User Typeahead Autocomplete - end

async function submitDevOpsCreate(e) {
    e.preventDefault();
    if (!currentTicketIdStr) return;

    const btn = document.getElementById('btnSubmitDevOpsCreate');
    const originalText = btn ? btn.innerHTML : 'Create';
    const projSelect = document.getElementById('devopsProjectSelect');
    let targetProject = projSelect ? projSelect.value : '';
    if (!targetProject && projSelect && projSelect.options.length > 0) {
        targetProject = projSelect.options[0].value;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Creating...';
    }

    try {
        // 1. Upload Pending Attachments directly to Azure DevOps
        const uploadedAttachmentUrls = [];
        if (devopsPendingAttachments.length > 0) {
            if (btn) btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Uploading Media (${devopsPendingAttachments.length})...`;

            for (let i = 0; i < devopsPendingAttachments.length; i++) {
                const att = devopsPendingAttachments[i];
                if (att.uploadedUrl) {
                    uploadedAttachmentUrls.push(att.uploadedUrl);
                } else if (att.file) {
                    const formData = new FormData();
                    formData.append('file', att.file);
                    formData.append('project', targetProject);

                    const upResp = await fetch('/api/devops/upload_attachment', {
                        method: 'POST',
                        body: formData
                    });

                    if (upResp.ok) {
                        const upData = await upResp.json();
                        if (upData.url) {
                            uploadedAttachmentUrls.push(upData.url);
                        }
                    } else {
                        const errData = await upResp.json().catch(() => ({}));
                        const errMsg = errData.error || `Upload failed with status ${upResp.status}`;
                        console.error(`Failed to upload attachment ${att.name} to DevOps:`, errMsg);
                        throw new Error(`Failed to upload attachment "${att.name}": ${errMsg}`);
                    }
                }
            }
        }

        if (btn) btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Creating Work Item...';

        await waitForPendingInlineUploads();

        // 2. Extract HTML contents from rich text editors
        const descContent = devopsDescEditor ? devopsDescEditor.getHTML() : '';
        const reproContent = devopsReproEditor ? devopsReproEditor.getHTML() : '';

        // 3. Extract Assigned User value
        const assignedVal = document.getElementById('devopsAssignedValue') ? document.getElementById('devopsAssignedValue').value : '';
        const assignedInput = document.getElementById('devopsAssignedInput') ? document.getElementById('devopsAssignedInput').value.trim() : '';
        const finalAssigned = assignedVal || assignedInput;

        // 4. Create the Work Item with linked attachment URLs
        const payload = {
            ticket_id: currentTicketIdStr,
            project: targetProject,
            type: document.getElementById('devopsTypeSelect').value,
            title: document.getElementById('devopsTitleInput').value.trim(),
            description: descContent,
            assigned_to: finalAssigned,
            area_path: document.getElementById('devopsAreaSelect').value,
            iteration_path: document.getElementById('devopsIterationSelect').value,
            priority: document.getElementById('devopsPrioritySelect').value,
            tags: document.getElementById('devopsTagsInput').value.trim(),
            attachment_urls: uploadedAttachmentUrls
        };

        if (payload.type.toLowerCase() === 'bug') {
            payload.severity = document.getElementById('devopsSeveritySelect').value;
            payload.repro_steps = reproContent;
            payload.system_info = document.getElementById('devopsSystemInfoInput').value.trim();
        }

        const resp = await fetch('/api/devops/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await resp.json();
        if (resp.ok && data.success) {
            showToast(`Created & Linked Work Item #${data.work_item.id} with ${uploadedAttachmentUrls.length} attachment(s)`, false);
            closeDevOpsCreateDrawer();
            loadLinkedDevOpsItems(currentTicketIdStr);
        } else {
            alert(data.error || 'Failed to create work item in Azure DevOps');
        }
    } catch (err) {
        console.error('Error creating DevOps item:', err);
        alert(err.message || 'Network error while creating work item in Azure DevOps');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
}
// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Azure DevOps Multi-Project and Active Sprint Logic - end

async function closeTicketDialog() {
    if (!currentTicketRow) return;
    if (!confirm('Are you sure you want to close this ticket?')) return;

    try {
        const response = await fetch('/api/close_ticket', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_number: currentTicketRow,
                ticket_id: currentTicketIdStr
            })
        });

        if (response.ok) {
            closeModal();
            loadTickets();
        }
    } catch (error) {
        console.error('Error closing ticket:', error);
    }
}

function closeTimeline() {
    const modal = document.getElementById('timelineModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
}

function showTimeline(ticketId, subject, displayId = '') {
    const infoEl = document.getElementById('timelineTicketInfo');
    if (infoEl) infoEl.textContent = `Ticket: ${subject} (#${displayId || truncateTicketId(ticketId)})`;

    const listEl = document.getElementById('timelineList');
    if (listEl) listEl.innerHTML = '<p class="text-center py-4">Loading timeline...</p>';

    openModal('timelineModal');
    socket.emit('get_ticket_timeline', { ticket_id: ticketId });
}

function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
}

window.onTimeRangeChange = function() {
    const range = document.getElementById('timeRangeSelect').value;
    currentTimeRange = range;
    const customInputs = document.getElementById('customDateInputs');
    if (range === 'custom') {
        customInputs.classList.remove('d-none');
        customInputs.classList.add('d-flex');
    } else {
        customInputs.classList.remove('d-flex');
        customInputs.classList.add('d-none');
        displayTickets();
    }
};

window.applyCustomDates = function() {
    customFromDate = document.getElementById('fromDateInput').value;
    customToDate = document.getElementById('toDateInput').value;
    displayTickets();
};

// Initial setup
document.addEventListener('DOMContentLoaded', async () => {
    const savedTheme = localStorage.getItem('darkMode') === 'true';
    if (savedTheme) {
        document.body.classList.add('dark-mode');
        updateThemeButton(true);
    }

    // Initialize Flatpickr date pickers
    if (typeof flatpickr !== 'undefined') {
        flatpickr("#fromDateInput", {
            dateFormat: "d-m-Y",
            allowInput: true
        });
        flatpickr("#toDateInput", {
            dateFormat: "d-m-Y",
            allowInput: true
        });
        initTimeLimitPicker();
    }

    if (window.RoosterModules && !replyEditor) {
        initRichEditors();
    }

    await fetchContacts();
    await loadAssignableUsers();
    initEmailTagInputs();

    await loadTickets();

    // Parse filters from URL query parameters (Management Console redirect)
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('status')) {
        const status = urlParams.get('status');
        currentFilter = normalizeStatus(status);
    }
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === currentFilter);
    });
    if (urlParams.has('assignee')) {
        selectFilterCombobox('assigned', urlParams.get('assignee'));
    }
    if (urlParams.has('domain')) {
        selectFilterCombobox('customer', urlParams.get('domain'));
    }
    if (urlParams.has('search')) {
        const searchInput = document.getElementById('search');
        if (searchInput) {
            searchInput.value = urlParams.get('search');
        }
    }
    if (urlParams.has('time_range')) {
        const timeRange = urlParams.get('time_range');
        const select = document.getElementById('timeRangeSelect');
        if (select) {
            select.value = timeRange;
            currentTimeRange = timeRange;
            onTimeRangeChange();
        }
    }
    if (urlParams.has('from') && urlParams.has('to')) {
        const select = document.getElementById('timeRangeSelect');
        if (select) {
            select.value = 'custom';
            currentTimeRange = 'custom';
            onTimeRangeChange();
        }
        const fromInput = document.getElementById('fromDateInput');
        const toInput = document.getElementById('toDateInput');
        if (fromInput && toInput) {
            fromInput.value = urlParams.get('from');
            toInput.value = urlParams.get('to');
            customFromDate = urlParams.get('from');
            customToDate = urlParams.get('to');
        }
    }

    const pillContainer = document.getElementById('visibilityPill');
    if (pillContainer) {
        pillContainer.setAttribute('data-active', currentVisibility);
        document.querySelectorAll('.pill-option').forEach(o => {
            o.classList.toggle('active', o.dataset.visibility === currentVisibility);
        });
    }
    displayTickets();

    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', function () {
            document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
            this.classList.add('active');
            currentFilter = this.dataset.filter;
            displayTickets();
        });
    });

    const visibilityPillElem = document.getElementById('visibilityPill');
    if (visibilityPillElem) {
        visibilityPillElem.addEventListener('click', function (e) {
            const targetOption = e.target.closest('.pill-option');
            let visibility = currentVisibility;
            if (targetOption) {
                visibility = targetOption.dataset.visibility;
            } else {
                visibility = currentVisibility === 'mine' ? 'all' : 'mine';
            }
            document.querySelectorAll('.pill-option').forEach(o => {
                o.classList.toggle('active', o.dataset.visibility === visibility);
            });
            visibilityPillElem.setAttribute('data-active', visibility);
            currentVisibility = visibility;
            displayTickets();
        });
    }

    const searchInput = document.getElementById('search');
    if (searchInput) {
        searchInput.addEventListener('input', displayTickets);
    }
});

// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Refresh Button and Relative Time Tooltip Logic - start
let lastRefreshedTimestamp = Date.now();

function getRelativeRefreshTimeString() {
    if (!lastRefreshedTimestamp) return 'Refreshed just now';
    const diffSeconds = Math.max(0, Math.floor((Date.now() - lastRefreshedTimestamp) / 1000));
    
    if (diffSeconds < 5) {
        return 'Refreshed just now';
    } else if (diffSeconds < 60) {
        return `Refreshed ${diffSeconds} second${diffSeconds === 1 ? '' : 's'} ago`;
    }
    
    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) {
        return `Refreshed ${diffMinutes} min${diffMinutes === 1 ? '' : 's'} ago`;
    }
    
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) {
        return `Refreshed ${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
    }
    
    const diffDays = Math.floor(diffHours / 24);
    return `Refreshed ${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
}

function updateRefreshTooltip() {
    const btn = document.getElementById('btnRefreshTickets');
    if (btn) {
        btn.setAttribute('title', getRelativeRefreshTimeString());
    }
}

async function manualRefreshTickets() {
    const icon = document.getElementById('refreshIcon');
    const indicator = document.getElementById('refreshIndicator');
    
    if (icon) icon.classList.add('fa-spin');
    if (indicator) indicator.classList.add('show');
    
    try {
        await loadTickets();
        lastRefreshedTimestamp = Date.now();
        updateRefreshTooltip();
    } finally {
        setTimeout(() => {
            if (icon) icon.classList.remove('fa-spin');
            if (indicator) indicator.classList.remove('show');
        }, 600);
    }
}

// Bind hover event listener to dynamically refresh relative time on hover
document.addEventListener('DOMContentLoaded', () => {
    const refreshBtn = document.getElementById('btnRefreshTickets');
    if (refreshBtn) {
        refreshBtn.addEventListener('mouseenter', updateRefreshTooltip);
    }
});

// Auto-refresh (every 30 seconds)
setInterval(() => {
    const indicator = document.getElementById('refreshIndicator');
    if (indicator) {
        indicator.classList.add('show');
        loadTickets();
        setTimeout(() => indicator.classList.remove('show'), 2000);
    }
}, 30000);
// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Refresh Button and Relative Time Tooltip Logic - end

// Socket events
socket.on('connect', () => {
    console.log('✓ Connected to server');
    socket.emit('refresh_tickets');
});

socket.on('stats_update', (stats) => {
    updateStats(stats);
});

socket.on('ticket_updated', (data) => {
    loadTickets();
    if (data && data.ticket_id && String(data.ticket_id) === String(currentTicketIdStr)) {
        if (data.assigned_to !== undefined) {
            const assignedInput = document.getElementById('modal-assigned-input');
            const legacySelect = document.getElementById('modal-assignment');
            const aVal = (data.assigned_to && data.assigned_to !== 'Unassigned') ? data.assigned_to : '';
            if (assignedInput) {
                assignedInput.value = aVal;
                assignedInput.dataset.activeUser = aVal;
            }
            if (legacySelect) legacySelect.value = data.assigned_to || 'Unassigned';
        }
        if (data.co_worker !== undefined) {
            const coworkerInput = document.getElementById('modal-coworker-input');
            const infoCoworker = document.getElementById('modal-info-coworker');
            const cwVal = data.co_worker || '';
            if (coworkerInput) {
                coworkerInput.value = cwVal;
                coworkerInput.dataset.activeUser = cwVal;
            }
            if (infoCoworker) infoCoworker.textContent = cwVal || 'None';
        }
        if (data.co_worker_time_limit !== undefined) {
            const infoTimeLimit = document.getElementById('modal-info-timelimit');
            if (infoTimeLimit) {
                infoTimeLimit.textContent = data.co_worker_time_limit ? formatTimeFirstAmPm(new Date(data.co_worker_time_limit)) : 'None';
            }
            if (typeof updateTimeLimitControls === 'function') {
                updateTimeLimitControls(data.co_worker_time_limit);
            }
        }
        if (data.running_title !== undefined) {
            updateModalRunningTitle(data.running_title);
        }

        // Auto-refresh conversation thread if this ticket is open in the modal
        fetch(`/api/ticket_messages/${encodeURIComponent(currentTicketIdStr)}`)
            .then(res => res.ok ? res.json() : null)
            .then(d => {
                if (d && d.messages) {
                    renderThread(d.messages, d.default_reply_message_id);
                    populateEmailTicketChips(d.messages);
                }
            })
            .catch(err => console.error("Error refreshing open modal thread:", err));
    }
});
socket.on('ticket_status_toggled', () => loadTickets());
socket.on('email_sent', (data) => {
    loadTickets();
    if (currentTicketIdStr && (!data || !data.ticket_id || String(data.ticket_id) === String(currentTicketIdStr))) {
        fetch(`/api/ticket_messages/${encodeURIComponent(currentTicketIdStr)}`)
            .then(res => res.ok ? res.json() : null)
            .then(d => {
                if (d && d.messages) {
                    renderThread(d.messages, d.default_reply_message_id);
                    populateEmailTicketChips(d.messages);
                }
            })
            .catch(err => console.error("Error refreshing open modal thread:", err));
    }
});

// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Azure DevOps Real-time State Update Socket Listener - start
socket.on('devops_item_updated', (data) => {
    if (!data) return;
    const { ticket_id, work_item_id, old_state, new_state } = data;
    
    // If ticket modal is open for this ticket, refresh linked items
    if (currentTicketIdStr && String(currentTicketIdStr) === String(ticket_id)) {
        loadLinkedDevOpsItems(currentTicketIdStr);
    }
    
    showToast(`DevOps #${work_item_id}: ${old_state} ➔ ${new_state}`, false);
});
// Bilal Khan (28/08/2026) Issue No  Sheet_Name  - Azure DevOps Real-time State Update Socket Listener - end

// Real-time synchronization for client groups
socket.on('client_stats_update', async () => {
    try {
        await loadClientGroups();
        displayTickets();
    } catch (err) {
        console.error("Error synchronizing client groups:", err);
    }
});

// Global state for audit logs
let cachedAuditLogs = [];
let auditGrid = null;

// Handle timeline updates
socket.on('ticket_timeline_update', (data) => {
    cachedAuditLogs = data.timeline || [];
    renderAuditLogs();
    calculateAndDisplaySLA(cachedAuditLogs);
});

function renderAuditLogs() {
    const gridContainer = document.getElementById('auditGrid');
    const emptyState = document.getElementById('auditEmptyState');
    if (!gridContainer) return;

    const internalOnly = document.getElementById('showInternalOnly').checked;

    // Deduplicate logs (noise reduction)
    const uniqueLogs = [];
    const seenEvents = new Set();
    cachedAuditLogs.forEach(ev => {
        const key = `${ev.timestamp}-${ev.action_type}-${ev.actor_id}`;
        if (!seenEvents.has(key)) {
            uniqueLogs.push(ev);
            seenEvents.add(key);
        }
    });

    const filteredData = uniqueLogs.filter(ev => {
        if (!internalOnly) {
            return !['AI_DRAFT_GENERATED', 'NOTE_ADDED', 'AI_DRAFT_UPDATED'].includes(ev.action_type);
        }
        return true;
    }).map(ev => {
        const ts = new Date(ev.timestamp);
        return [
            ts.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
            ts.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true }),
            ev.action_type,
            ev.actor_id || 'System',
            ev.event_text || ev.description
        ];
    });

    if (filteredData.length === 0) {
        gridContainer.classList.add('d-none');
        emptyState.classList.remove('d-none');
        return;
    }

    gridContainer.classList.remove('d-none');
    emptyState.classList.add('d-none');

    if (auditGrid) auditGrid.destroy();

    const columns = [
        { name: 'Date', width: '120px', sort: true },
        { name: 'Time', width: '100px', sort: true },
        {
            name: 'Action',
            width: '120px',
            formatter: (cell) => {
                let badgeClass = 'badge-ai';
                let label = cell.replace('_', ' ').toUpperCase();
                if (cell === 'MESSAGE_RECEIVED') { badgeClass = 'badge-received'; label = 'Received'; }
                else if (cell === 'MESSAGE_SENT') { badgeClass = 'badge-sent'; label = 'Sent'; }
                else if (cell === 'STATUS_CHANGED') { badgeClass = 'badge-status'; label = 'Status'; }
                else if (cell === 'ASSIGNMENT_CHANGED') { badgeClass = 'badge-assign'; label = 'Assign'; }
                else if (cell === 'NOTE_ADDED') { badgeClass = 'badge-assign'; label = 'Note'; }
                else if (cell === 'COWORKER_CHANGED') { badgeClass = 'badge-coworker'; label = 'Co-Worker'; }
                else if (cell === 'TIMELIMIT_CHANGED') { badgeClass = 'badge-timer'; label = 'Timer'; }

                return gridjs.html(`<span class="badge-audit ${badgeClass}">${label}</span>`);
            }
        },
        {
            name: 'Actor',
            width: '150px',
            formatter: (cell) => gridjs.html(`<div class="fw-bold text-truncate" title="${cell}">${cell}</div>`)
        },
        { name: 'Description' }
    ];

    // Metadata column removed as per user request

    auditGrid = new gridjs.Grid({
        columns: columns,
        data: filteredData,
        search: true,
        sort: true,
        pagination: { limit: 10 },
        className: { table: 'table table-hover mb-0' }
    }).render(gridContainer);
}

// Global helper for metadata popup (Grid.js context doesn't handle inline toggles well without complex plugins)
window.showMetadataPopup = (meta) => {
    const metaStr = JSON.stringify(meta, null, 4);
    alert("Metadata Details:\n\n" + metaStr); // Simplified for now, can be a Toast or another Modal
};

function calculateAndDisplaySLA(logs) {
    let createdTime = null;
    let firstResponseTime = null;
    let resolvedTime = null;
    let totalWait = 0;
    let waitStart = null;

    // Setting check: Internal Note as Response
    const internalNoteAsResponse = globalConfig.INTERNAL_NOTE_AS_RESPONSE === 'true' || globalConfig.INTERNAL_NOTE_AS_RESPONSE === true;

    logs.forEach(ev => {
        const ts = new Date(ev.timestamp);
        if (ev.action_type === 'TICKET_CREATED') createdTime = ts;

        // Handle response tracking
        const isOfficialResponse = ev.action_type === 'MESSAGE_SENT';
        const isNoteAsResponse = internalNoteAsResponse && ev.action_type === 'NOTE_ADDED';

        if ((isOfficialResponse || isNoteAsResponse) && (!firstResponseTime || ts < firstResponseTime)) {
            firstResponseTime = ts;
        }

        if (ev.action_type === 'STATUS_CHANGED' && (ev.metadata?.to === 'Closed' || ev.metadata?.to === 'Resolved')) {
            resolvedTime = ts;
        }

        if (ev.action_type === 'MESSAGE_RECEIVED') waitStart = ts;
        if (isOfficialResponse && waitStart) {
            totalWait += (ts - waitStart);
            waitStart = null;
        }
    });

    const update = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    if (createdTime) {
        if (firstResponseTime) {
            const diff = Math.round((firstResponseTime - createdTime) / 60000);
            update('sla-frt', diff + 'm');
            const badge = document.getElementById('sla-status');
            if (badge) {
                badge.textContent = diff < 240 ? 'SLA Met' : 'SLA Breached';
                badge.className = 'sla-status-badge ' + (diff < 240 ? 'met' : 'breached');
            }
        } else update('sla-frt', '-');

        if (resolvedTime) {
            update('sla-res', ((resolvedTime - createdTime) / 3600000).toFixed(1) + 'h');
        } else update('sla-res', '-');

        update('sla-wait', (totalWait / 3600000).toFixed(1) + 'h');
    }
}

function exportTimeline() {
    const internalOnly = document.getElementById('showInternalOnly').checked;

    const toExport = cachedAuditLogs.filter(ev => {
        if (!internalOnly) {
            return !['AI_DRAFT_GENERATED', 'NOTE_ADDED', 'AI_DRAFT_UPDATED'].includes(ev.action_type);
        }
        return true;
    });

    if (toExport.length === 0) return alert("No filtered data to export");

    const headers = ["Date", "Time", "Action", "Actor", "Description"];
    if (internalOnly) headers.push("Metadata");

    const rows = toExport.map(ev => {
        const ts = new Date(ev.timestamp);
        const row = [
            ts.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-'),
            ts.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }),
            ev.action_type,
            ev.actor_id,
            ev.event_text || ev.description || ""
        ];
        if (internalOnly) {
            row.push(JSON.stringify(ev.metadata || {}));
        }
        return row;
    });

    let csvContent = "data:text/csv;charset=utf-8,"
        + headers.map(h => `"${h}"`).join(",") + "\n"
        + rows.map(row => row.map(cell => `"${(cell || "").toString().replace(/"/g, '""')}"`).join(",")).join("\n");

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `ticket_${currentTicketIdStr || 'logs'}_audit.csv`);
    document.body.appendChild(link); // Required for FF
    link.click();
    document.body.removeChild(link);
}

socket.on('ticket_locked', (data) => {
    const t = currentTickets.find(x => x.ticket_id === data.ticket_id);
    if (t) {
        t.locked_by = data.locked_by;
        t.locked_by_username = data.locked_by_username;
        displayTickets();
    } else {
        const card = document.querySelector(`.ticket-card[data-ticket-id="${data.ticket_id}"]`);
        if (card) card.classList.add('locked-by-other');
    }

    if (currentTicketIdStr === data.ticket_id && data.locked_by !== 'me') {
        const lockStatus = document.getElementById('lockStatus');
        if (lockStatus) {
            const lockUser = data.locked_by_username || data.locked_by;
            const firstName = getLockUserFirstName(lockUser);
            lockStatus.innerHTML = `<i class="fa fa-eye me-1"></i> Locked by ${escapeHtml(firstName)}`;
            lockStatus.title = `Locked by ${lockUser}`;
            lockStatus.classList.add('active');
        }
        if (typeof replyEditor !== 'undefined' && replyEditor) replyEditor.setEditable(false);
        const btnSave = document.getElementById('btnSave');
        const btnSend = document.getElementById('btnSend');
        const statusSelect = document.getElementById('modal-status');
        if (btnSave) btnSave.disabled = true;
        if (btnSend) btnSend.disabled = true;
        if (statusSelect) statusSelect.disabled = true;
        isTicketLocked = true;
    }
});

socket.on('ticket_unlocked', (data) => {
    const t = currentTickets.find(x => x.ticket_id === data.ticket_id);
    if (t) {
        t.locked_by = null;
        t.locked_by_username = null;
        displayTickets();
    } else {
        const card = document.querySelector(`.ticket-card[data-ticket-id="${data.ticket_id}"]`);
        if (card) card.classList.remove('locked-by-other');
    }

    if (currentTicketIdStr === data.ticket_id) {
        const lockStatus = document.getElementById('lockStatus');
        if (lockStatus) lockStatus.classList.remove('active');
        if (typeof replyEditor !== 'undefined' && replyEditor) replyEditor.setEditable(true);
        const btnSave = document.getElementById('btnSave');
        const btnSend = document.getElementById('btnSend');
        const statusSelect = document.getElementById('modal-status');
        if (btnSave) btnSave.disabled = false;
        if (btnSend) btnSend.disabled = false;
        if (statusSelect) statusSelect.disabled = false;
        isTicketLocked = false;
        socket.emit('lock_ticket', { ticket_id: currentTicketIdStr });
    }
});

// Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Require old password verification and confirmation - start
function showChangePasswordModal(username) {
    const user = username || (typeof currentUsername !== 'undefined' ? currentUsername : '');
    const userElem = document.getElementById('changePasswordUsername');
    if (userElem) userElem.textContent = user;
    const oldInput = document.getElementById('changePasswordOldInput');
    const newInput = document.getElementById('changePasswordNewInput');
    const confirmInput = document.getElementById('changePasswordConfirmInput');
    if (oldInput) oldInput.value = '';
    if (newInput) newInput.value = '';
    if (confirmInput) confirmInput.value = '';

    const modalElem = document.getElementById('changePasswordModal');
    if (modalElem) {
        if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            const bsModal = bootstrap.Modal.getInstance(modalElem) || new bootstrap.Modal(modalElem);
            bsModal.show();
        } else {
            modalElem.style.display = 'block';
            modalElem.classList.add('show');
        }
    }
}

function closeChangePasswordModal() {
    const modalElem = document.getElementById('changePasswordModal');
    if (modalElem) {
        if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            const bsModal = bootstrap.Modal.getInstance(modalElem);
            if (bsModal) bsModal.hide();
        }
        modalElem.style.display = 'none';
        modalElem.classList.remove('show');
    }
}

async function handleDashboardChangePassword(e) {
    e.preventDefault();
    const oldInput = document.getElementById('changePasswordOldInput');
    const newInput = document.getElementById('changePasswordNewInput');
    const confirmInput = document.getElementById('changePasswordConfirmInput');

    const oldPassword = oldInput ? oldInput.value : '';
    const newPassword = newInput ? newInput.value : '';
    const confirmPassword = confirmInput ? confirmInput.value : '';
    const btn = document.getElementById('btnSubmitChangePassword');
    const originalText = btn ? btn.textContent : 'Update Password';

    if (!oldPassword) {
        alert('Please enter your current (old) password');
        return;
    }

    if (!newPassword || newPassword.length < 6) {
        alert('New password must be at least 6 characters long');
        return;
    }

    if (newPassword !== confirmPassword) {
        alert('New password and confirmation password do not match');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Updating...';
    }

    try {
        const formData = new FormData();
        formData.append('old_password', oldPassword);
        formData.append('new_password', newPassword);
        formData.append('confirm_password', confirmPassword);

        const resp = await fetch('/api/user/change-password', {
            method: 'POST',
            body: formData
        });

        const res = await resp.json();
        if (resp.ok && res.success) {
            showToast('✅ Password updated successfully!', 'success');
            closeChangePasswordModal();
        } else {
            alert(res.error || 'Failed to update password');
        }
    } catch (err) {
        console.error('Password change error:', err);
        alert('Network error while updating password');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
}
// Bilal Khan (31/08/2026) Issue No 14 Sheet_Name  - Require old password verification and confirmation - end
// =============================================================================
// Manual Ticket Merge and Similarity Suggestions Controller
// =============================================================================

let selectedMergeTargetId = null;
let mergeSearchDebounceTimer = null;
let currentMergeSuggestions = [];

/**
 * Fetch and display automated similarity suggestions for the active ticket.
 * Shows a numeric indicator on the Merge Ticket button when duplicates are detected.
 *
 * @param {string} ticketId - Current ticket ID
 */
async function loadMergeSuggestions(ticketId) {
    const badge = document.getElementById('mergeSuggestionBadge');
    if (!badge || !ticketId) return;

    try {
        const resp = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}/merge-suggestions`);
        if (!resp.ok) {
            badge.style.display = 'none';
            return;
        }
        const data = await resp.json();
        currentMergeSuggestions = data.suggestions || [];

        if (currentMergeSuggestions.length > 0) {
            badge.textContent = `${currentMergeSuggestions.length} Suggested`;
            badge.style.display = 'inline-block';
        } else {
            badge.style.display = 'none';
        }
    } catch (err) {
        console.error('Error fetching merge suggestions:', err);
        badge.style.display = 'none';
    }
}

/**
 * Open the modal allowing staff to manually search or select a suggested target ticket.
 */
function openMergeModal() {
    const modal = document.getElementById('mergeModal');
    if (!modal) return;

    selectedMergeTargetId = null;
    const btnConfirm = document.getElementById('btnConfirmMerge');
    if (btnConfirm) btnConfirm.disabled = true;

    const searchInput = document.getElementById('mergeSearchInput');
    if (searchInput) searchInput.value = '';

    const clearBtn = document.getElementById('mergeSearchClearBtn');
    if (clearBtn) clearBtn.style.display = 'none';

    const searchResults = document.getElementById('mergeSearchResults');
    if (searchResults) searchResults.innerHTML = '';

    const container = document.getElementById('mergeSuggestionsContainer');
    const list = document.getElementById('mergeSuggestionsList');
    const countEl = document.getElementById('mergeSuggestionCount');

    if (currentMergeSuggestions && currentMergeSuggestions.length > 0) {
        if (countEl) countEl.textContent = currentMergeSuggestions.length;
        if (list) {
            list.innerHTML = currentMergeSuggestions.map(s => renderMergeTicketCard(s, true)).join('');
        }
        if (container) container.style.display = 'block';
    } else {
        if (container) container.style.display = 'none';
    }

    modal.classList.add('active');
    modal.style.display = 'flex';
}

/**
 * Close the merge ticket modal and clear active selections.
 */
function closeMergeModal() {
    const modal = document.getElementById('mergeModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
    selectedMergeTargetId = null;
}

/**
 * Render an individual ticket card for suggested matches or manual search results.
 *
 * @param {Object} ticket - Ticket data object
 * @param {boolean} isSuggestion - Whether card represents an automated suggestion
 * @returns {string} HTML string
 */
function renderMergeTicketCard(ticket, isSuggestion = false) {
    const targetId = ticket.target_ticket_id || ticket.ticket_id;
    const isSelected = selectedMergeTargetId === targetId;
    const scoreHtml = isSuggestion && ticket.similarity_score
        ? `<span class="merge-score-pill">${Math.round(ticket.similarity_score * 100)}% Match</span>`
        : '';
    const dismissBtn = isSuggestion
        ? `<button type="button" class="merge-card-dismiss" title="Dismiss suggestion" onclick="dismissMergeSuggestion('${escapeHtml(targetId)}', event)"><i class="fa fa-times"></i></button>`
        : '';
    const statusStr = ticket.status || 'Open';
    const statusClass = `status-${statusStr.toLowerCase().replace(/\s+/g, '-')}`;

    return `
        <div class="merge-ticket-card ${isSelected ? 'selected' : ''}" data-ticket-id="${escapeHtml(targetId)}" onclick="selectMergeTarget('${escapeHtml(targetId)}', this)">
            <div class="merge-card-header">
                <span class="merge-card-id">${escapeHtml(ticket.display_id || truncateTicketId(targetId))}</span>
                <span class="merge-card-status ${statusClass}">${escapeHtml(statusStr)}</span>
                ${scoreHtml}
                ${dismissBtn}
            </div>
            <div class="merge-card-subject">${escapeHtml(ticket.subject || 'No Subject')}</div>
            <div class="merge-card-meta">
                <span><i class="fa fa-envelope me-1"></i>${escapeHtml(ticket.customer_email || 'Unknown')}</span>
                <span><i class="fa fa-clock me-1"></i>${formatDate(ticket.last_updated || ticket.created_at)}</span>
            </div>
        </div>
    `;
}

/**
 * Highlight and select the target ticket for the consolidation process.
 *
 * @param {string} targetId - Selected target ticket ID
 * @param {HTMLElement} el - Clicked card element
 */
function selectMergeTarget(targetId, el) {
    selectedMergeTargetId = targetId;
    document.querySelectorAll('.merge-ticket-card').forEach(c => c.classList.remove('selected'));
    if (el) el.classList.add('selected');

    const btnConfirm = document.getElementById('btnConfirmMerge');
    if (btnConfirm) btnConfirm.disabled = false;
}

/**
 * Dismiss an automated suggestion pair so it will no longer flag for staff attention.
 *
 * @param {string} targetId - Target ticket ID to dismiss
 * @param {Event} event - DOM click event
 */
async function dismissMergeSuggestion(targetId, event) {
    if (event) event.stopPropagation();
    if (!currentTicketIdStr || !targetId) return;

    try {
        await fetch(`/api/tickets/${encodeURIComponent(currentTicketIdStr)}/merge-suggestions/${encodeURIComponent(targetId)}/dismiss`, {
            method: 'POST'
        });
        await loadMergeSuggestions(currentTicketIdStr);

        const container = document.getElementById('mergeSuggestionsContainer');
        const list = document.getElementById('mergeSuggestionsList');
        const countEl = document.getElementById('mergeSuggestionCount');

        if (currentMergeSuggestions && currentMergeSuggestions.length > 0) {
            if (countEl) countEl.textContent = currentMergeSuggestions.length;
            if (list) {
                list.innerHTML = currentMergeSuggestions.map(s => renderMergeTicketCard(s, true)).join('');
            }
            if (container) container.style.display = 'block';
        } else {
            if (container) container.style.display = 'none';
        }
    } catch (err) {
        console.error('Error dismissing suggestion:', err);
    }
}

/**
 * Handle debounced typing in the manual target search input.
 *
 * @param {string} value - Current search input string
 */
function handleMergeSearchInput(value) {
    const clearBtn = document.getElementById('mergeSearchClearBtn');
    if (clearBtn) clearBtn.style.display = value && value.trim() ? 'block' : 'none';

    clearTimeout(mergeSearchDebounceTimer);
    mergeSearchDebounceTimer = setTimeout(() => {
        runMergeSearch(value);
    }, 300);
}

/**
 * Clear the search box and reset search results.
 */
function clearMergeSearch() {
    const searchInput = document.getElementById('mergeSearchInput');
    if (searchInput) searchInput.value = '';

    const clearBtn = document.getElementById('mergeSearchClearBtn');
    if (clearBtn) clearBtn.style.display = 'none';

    const searchResults = document.getElementById('mergeSearchResults');
    if (searchResults) searchResults.innerHTML = '';
}

/**
 * Query the backend for tickets matching the search string.
 *
 * @param {string} query - Raw search query
 */
async function runMergeSearch(query) {
    const resultsContainer = document.getElementById('mergeSearchResults');
    if (!resultsContainer) return;

    if (!query || query.trim().length < 2) {
        resultsContainer.innerHTML = '';
        return;
    }

    resultsContainer.innerHTML = `
        <div class="p-3 text-center text-muted small">
            <i class="fa fa-spinner fa-spin me-2"></i> Searching tickets...
        </div>
    `;

    try {
        const resp = await fetch(`/api/tickets/search-for-merge?q=${encodeURIComponent(query.trim())}&exclude=${encodeURIComponent(currentTicketIdStr || '')}`);
        if (!resp.ok) {
            resultsContainer.innerHTML = `<div class="p-3 text-center text-muted small">Search failed.</div>`;
            return;
        }

        const data = await resp.json();
        const tickets = data.tickets || [];

        if (tickets.length === 0) {
            resultsContainer.innerHTML = `
                <div class="p-3 text-center text-muted small">
                    <i class="fa fa-info-circle me-1"></i> No matching tickets found.
                </div>
            `;
            return;
        }

        resultsContainer.innerHTML = tickets.map(t => renderMergeTicketCard(t, false)).join('');
    } catch (err) {
        console.error('Error searching tickets for merge:', err);
        resultsContainer.innerHTML = `<div class="p-3 text-center text-danger small">Network error while searching.</div>`;
    }
}

/**
 * Execute the atomic merge request against the backend.
 */
async function confirmMergeExecution() {
    if (!selectedMergeTargetId || !currentTicketIdStr) {
        showToast('Please select a target ticket to merge into.', true);
        return;
    }

    const btnConfirm = document.getElementById('btnConfirmMerge');
    if (btnConfirm) {
        btnConfirm.disabled = true;
        btnConfirm.innerHTML = '<i class="fa fa-spinner fa-spin me-1"></i> Merging...';
    }

    try {
        const resp = await fetch(`/api/tickets/${encodeURIComponent(currentTicketIdStr)}/merge`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target_ticket_id: selectedMergeTargetId })
        });

        const data = await resp.json();
        if (resp.ok && data.success) {
            showToast('✅ Ticket merged successfully.', false);
            closeMergeModal();
            closeModal();
            loadTickets();
        } else {
            showToast(data.error || 'Failed to merge ticket.', true);
            if (btnConfirm) {
                btnConfirm.disabled = false;
                btnConfirm.innerHTML = '<i class="fa fa-code-merge me-1"></i> Merge into Selected Ticket';
            }
        }
    } catch (err) {
        console.error('Error executing merge:', err);
        showToast('Network error while processing merge.', true);
        if (btnConfirm) {
            btnConfirm.disabled = false;
            btnConfirm.innerHTML = '<i class="fa fa-code-merge me-1"></i> Merge into Selected Ticket';
        }
    }
}
// =============================================================================
// Universal Modal Stack Controller (Click Outside & ESC Key Management)
// =============================================================================

/**
 * Return open modals ordered by descending z-index / stacking priority.
 *
 * @returns {Array<{id: string, close: Function}>} Active open modals
 */
function getActiveModalStack() {
    const modalOrder = [
        { id: 'domainSafetyModal', close: closeDomainSafetyModal },
        { id: 'stopTimerModal', close: closeStopTimerModal },
        { id: 'quickAddModal', close: closeQuickAddModal },
        { id: 'mergeModal', close: closeMergeModal },
        { id: 'previewModal', close: closePreview },
        { id: 'timelineModal', close: closeTimeline },
        { id: 'ticketModal', close: closeModal }
    ];

    return modalOrder.filter(m => {
        const el = document.getElementById(m.id);
        if (!el) return false;
        const style = window.getComputedStyle(el);
        return el.classList.contains('active') && style.display !== 'none' && style.visibility !== 'hidden';
    });
}

/**
 * Close only the topmost active modal dialog.
 *
 * @returns {boolean} True if a modal was closed
 */
function closeTopMostModal() {
    const stack = getActiveModalStack();
    if (stack.length > 0) {
        stack[0].close();
        return true;
    }
    return false;
}

// Universal modal backdrop click handler - clicking outside modal content closes the top modal
document.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('modal')) {
        // Find which modal was clicked
        const clickedId = e.target.id;
        const stack = getActiveModalStack();
        const targetEntry = stack.find(m => m.id === clickedId);
        if (targetEntry) {
            targetEntry.close();
        } else {
            closeTopMostModal();
        }
    }
});

// Universal ESC key listener - closes the topmost active modal
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const activeEl = document.activeElement;
        const isCombobox = activeEl && (activeEl.classList.contains('combobox-input') || activeEl.classList.contains('running-title-input'));
        if (isCombobox && activeEl.value) {
            return;
        }
        closeTopMostModal();
    }
});
