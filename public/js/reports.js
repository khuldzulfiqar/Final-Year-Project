// =====================
// SIDEBAR / DROPDOWN / LOGOUT (same behaviour as the other admin pages)
// =====================
const toggleBtn = document.getElementById('toggleBtn');
const sidebar = document.getElementById('sidebar');
const mainContent = document.getElementById('mainContent');
toggleBtn.addEventListener('click', () => {
  sidebar.classList.toggle('hidden');
  mainContent.classList.toggle('expanded');
});

const avatarBtn = document.getElementById('avatarBtn');
const avatarDropdown = document.getElementById('avatarDropdown');
avatarBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  avatarDropdown.classList.toggle('show');
});
document.addEventListener('click', () => avatarDropdown.classList.remove('show'));

function logout() {
  localStorage.clear();
  sessionStorage.clear();
  window.location.href = '/';
}
document.getElementById('logoutBtn').addEventListener('click', logout);
document.getElementById('dropdownLogout').addEventListener('click', logout);

// =====================
// REPORT STATE
// =====================
let reportType = 'psychiatrists';   // 'psychiatrists' | 'patients'
let currentReport = null;           // last response from the server

const periodSelect = document.getElementById('periodSelect');
const customRange = document.getElementById('customRange');
const fromDate = document.getElementById('fromDate');
const toDate = document.getElementById('toDate');
const searchInput = document.getElementById('searchInput');
const generateBtn = document.getElementById('generateBtn');
const pdfBtn = document.getElementById('pdfBtn');
const errorBox = document.getElementById('errorBox');
const rangeText = document.getElementById('rangeText');
const summaryCards = document.getElementById('summaryCards');
const reportHead = document.getElementById('reportHead');
const reportBody = document.getElementById('reportBody');

const PERIOD_LABELS = {
  weekly: 'Weekly (last 7 days)',
  '15days': 'Last 15 days',
  monthly: 'Monthly (last 30 days)',
  custom: 'Custom range'
};

// Table columns for each report type
const COLUMNS = {
  psychiatrists: [
    { label: 'Psychiatrist', get: r => r.name, sub: r => r.specialization, cls: '' },
    { label: 'Total', get: r => r.total, cls: 'num' },
    { label: 'Accepted', get: r => r.accepted, cls: 'num', pill: 'ok' },
    { label: 'Rejected', get: r => r.rejected, cls: 'num', pill: 'bad' },
    { label: 'Completed', get: r => r.completed, cls: 'num', pill: 'ok' },
    { label: 'Pending', get: r => r.pending, cls: 'num', pill: 'wait' },
    { label: 'Expired', get: r => r.expired, cls: 'num' },
    { label: 'Online / In-person', get: r => `${r.onlineCompleted} / ${r.inPersonCompleted}`, cls: 'num' },
    { label: 'Acceptance', get: r => r.acceptanceRate + '%', cls: 'num' },
    { label: 'Completion', get: r => r.completionRate + '%', cls: 'num' },
    { label: 'Revenue (PKR)', get: r => r.revenue.toLocaleString(), cls: 'num' }
  ],
  patients: [
    { label: 'Patient', get: r => r.name, cls: '' },
    { label: 'Total', get: r => r.total, cls: 'num' },
    { label: 'Accepted', get: r => r.accepted, cls: 'num', pill: 'ok' },
    { label: 'Rejected', get: r => r.rejected, cls: 'num', pill: 'bad' },
    { label: 'Completed', get: r => r.completed, cls: 'num', pill: 'ok' },
    { label: 'Pending', get: r => r.pending, cls: 'num', pill: 'wait' },
    { label: 'Expired', get: r => r.expired, cls: 'num' },
    { label: 'Online / In-person', get: r => `${r.onlineCompleted} / ${r.inPersonCompleted}`, cls: 'num' },
    { label: 'Psychiatrists Seen', get: r => r.uniqueOthers, cls: 'num' },
    { label: 'Spent (PKR)', get: r => r.revenue.toLocaleString(), cls: 'num' }
  ]
};

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function showError(msg) {
  errorBox.textContent = msg || '';
  errorBox.style.display = msg ? 'block' : 'none';
}

// =====================
// LOAD REPORT
// =====================
async function generateReport() {
  showError('');
  const period = periodSelect.value;
  const params = new URLSearchParams({ period });
  if (period === 'custom') {
    if (!fromDate.value || !toDate.value) return showError('Please select both From and To dates.');
    params.append('from', fromDate.value);
    params.append('to', toDate.value);
  }

  generateBtn.disabled = true;
  pdfBtn.disabled = true;
  reportBody.innerHTML = `<tr><td colspan="12" class="rp-empty">Loading report...</td></tr>`;

  try {
    const res = await adminFetch(`/api/admin/reports/${reportType}?${params.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.success) {
      currentReport = null;
      summaryCards.innerHTML = '';
      rangeText.innerHTML = '';
      reportBody.innerHTML = '';
      return showError(data.message || 'Could not generate the report.');
    }
    currentReport = data;
    render();
  } catch (err) {
    console.log('Report error:', err);
    showError('Could not generate the report. Please try again.');
  } finally {
    generateBtn.disabled = false;
  }
}

function visibleRows() {
  if (!currentReport) return [];
  const q = searchInput.value.trim().toLowerCase();
  return q ? currentReport.rows.filter(r => r.name.toLowerCase().includes(q)) : currentReport.rows;
}

function render() {
  if (!currentReport) return;
  const { summary, from, to, period } = currentReport;
  const who = reportType === 'psychiatrists' ? 'Psychiatrists' : 'Patients';

  rangeText.innerHTML = `<b>${esc(PERIOD_LABELS[period] || period)}</b> &nbsp;|&nbsp; ${esc(from)} to ${esc(to)}`;

  const revLabel = reportType === 'psychiatrists' ? 'Revenue (PKR)' : 'Total Paid (PKR)';
  summaryCards.innerHTML = [
    ['', `${who} Active`, summary.people],
    ['', 'Total Appointments', summary.total],
    ['', 'Accepted', summary.accepted],
    ['rejected', 'Rejected', summary.rejected],
    ['completed', 'Sessions Completed', summary.completed],
    ['', 'Pending', summary.pending],
    ['', 'Expired', summary.expired],
    ['', revLabel, summary.revenue.toLocaleString()]
  ].map(([cls, label, val]) => `<div class="rp-stat ${cls}"><span>${esc(label)}</span><strong>${esc(val)}</strong></div>`).join('');

  const cols = COLUMNS[reportType];
  reportHead.innerHTML = `<tr>${cols.map(c => `<th class="${c.cls}">${esc(c.label)}</th>`).join('')}</tr>`;

  const rows = visibleRows();
  if (rows.length === 0) {
    reportBody.innerHTML = `<tr><td colspan="${cols.length}" class="rp-empty">No appointments found for this period</td></tr>`;
    pdfBtn.disabled = true;
    return;
  }

  reportBody.innerHTML = rows.map(r => `<tr>${cols.map(c => {
    const v = c.get(r);
    if (c.pill) return `<td class="${c.cls}"><span class="rp-pill ${v ? c.pill : ''}">${esc(v)}</span></td>`;
    if (!c.cls) {
      const sub = c.sub ? c.sub(r) : '';
      return `<td><span class="rp-name">${esc(v)}</span>${sub ? `<span class="rp-sub">${esc(sub)}</span>` : ''}</td>`;
    }
    return `<td class="${c.cls}">${esc(v)}</td>`;
  }).join('')}</tr>`).join('');

  pdfBtn.disabled = false;
}

// =====================
// EXPORT PDF
// =====================
function exportPDF() {
  if (!currentReport) return;
  if (!window.jspdf || !window.jspdf.jsPDF) return showError('PDF library could not be loaded. Check your internet connection.');

  const rows = visibleRows();
  if (rows.length === 0) return;

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const teal = [13, 115, 119];
  const isPsy = reportType === 'psychiatrists';
  const { summary, from, to, period } = currentReport;

  // header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(26, 26, 46);
  doc.text('Mind', 40, 44);
  const mindW = doc.getTextWidth('Mind');
  doc.setTextColor(...teal);
  doc.text('Bridge', 40 + mindW, 44);

  doc.setFontSize(14);
  doc.setTextColor(26, 26, 46);
  doc.text(isPsy ? 'Psychiatrist Appointment Report' : 'Patient Appointment Report', 40, 68);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(110, 110, 110);
  doc.text(`${PERIOD_LABELS[period] || period}  |  Session dates: ${from} to ${to}`, 40, 84);
  doc.text(`Generated: ${new Date().toLocaleString()}`, pageW - 40, 44, { align: 'right' });

  doc.setDrawColor(...teal);
  doc.setLineWidth(1.5);
  doc.line(40, 94, pageW - 40, 94);

  // summary line
  doc.setFontSize(10);
  doc.setTextColor(26, 26, 46);
  const money = summary.revenue.toLocaleString();
  doc.text(
    `${isPsy ? 'Psychiatrists' : 'Patients'}: ${summary.people}   Total: ${summary.total}   Accepted: ${summary.accepted}   ` +
    `Rejected: ${summary.rejected}   Completed: ${summary.completed}   Pending: ${summary.pending}   ` +
    `Expired: ${summary.expired}   ${isPsy ? 'Revenue' : 'Paid'}: PKR ${money}`,
    40, 112
  );

  // table (PDF fonts cannot show every character, so keep text plain)
  const cols = COLUMNS[reportType];
  const body = rows.map(r => cols.map(c => {
    const v = String(c.get(r));
    const sub = c.sub ? c.sub(r) : '';
    return sub ? `${v}\n${sub}` : v;
  }));

  doc.autoTable({
    startY: 124,
    head: [cols.map(c => c.label)],
    body,
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 5, textColor: [51, 51, 51] },
    headStyles: { fillColor: teal, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [240, 250, 250] },
    columnStyles: Object.fromEntries(cols.map((c, i) => [i, { halign: c.cls === 'num' ? 'center' : 'left' }])),
    margin: { left: 40, right: 40, bottom: 40 },
    didDrawPage: () => {
      const h = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setTextColor(150, 150, 150);
      doc.text('MindBridge - Admin Report', 40, h - 20);
      doc.text(`Page ${doc.internal.getCurrentPageInfo().pageNumber}`, pageW - 40, h - 20, { align: 'right' });
    }
  });

  const endY = doc.lastAutoTable.finalY + 16;
  doc.setFontSize(8);
  doc.setTextColor(130, 130, 130);
  

  doc.save(`mindbridge-${reportType}-report-${from}_to_${to}.pdf`);
}

// =====================
// EVENTS
// =====================
periodSelect.addEventListener('change', () => {
  customRange.classList.toggle('show', periodSelect.value === 'custom');
});

function setTab(type) {
  if (reportType === type) return;
  reportType = type;
  document.getElementById('tabPsy').classList.toggle('active', type === 'psychiatrists');
  document.getElementById('tabPat').classList.toggle('active', type === 'patients');
  searchInput.value = '';
  generateReport();
}
document.getElementById('tabPsy').addEventListener('click', () => setTab('psychiatrists'));
document.getElementById('tabPat').addEventListener('click', () => setTab('patients'));

generateBtn.addEventListener('click', generateReport);
pdfBtn.addEventListener('click', exportPDF);
searchInput.addEventListener('input', render);

// INITIAL LOAD
fromDate.value = todayStr(-6);
toDate.value = todayStr(0);
generateReport();
