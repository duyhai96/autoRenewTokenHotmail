const fs = require('fs');
const axios = require('axios');
const path = require('path');
const { shell, ipcRenderer } = require('electron');

const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const clearBtn = document.getElementById('clearBtn');
const btnOpenSuccess = document.getElementById('btnOpenSuccess');
const btnOpenError = document.getElementById('btnOpenError');
const accountInput = document.getElementById('accountInput');
const logArea = document.getElementById('logArea');
const totalCountSpan = document.getElementById('totalCount');
const successCountSpan = document.getElementById('successCount');
const failCountSpan = document.getElementById('failCount');

const outputDirDisplay = document.getElementById('outputDirDisplay');
const btnChooseDir = document.getElementById('btnChooseDir');
const checkExpireBtn = document.getElementById('checkExpireBtn');
const saveExpireBtn = document.getElementById('saveExpireBtn');
const exportDaysBtn = document.getElementById('exportDaysBtn');
const dateColumnIndexInput = document.getElementById('dateColumnIndex');
const dateFormatSelect = document.getElementById('dateFormat');
const EXPIRY_DAYS = 90; // Mặc định hết hạn sau 90 ngày
const WARNING_THRESHOLD = 5; // Cảnh báo khi còn dưới 5 ngày

const expiryTableContainer = document.getElementById('expiryTableContainer');
const expiryTableBody = document.getElementById('expiryTableBody');
const hideTableBtn = document.getElementById('hideTableBtn');
const filterTableSelect = document.getElementById('filterTableSelect');
const btnFilterTable = document.getElementById('btnFilterTable');

let lastCheckResults = []; // Lưu lại kết quả kiểm tra gần nhất để lọc nhanh

let isRunning = false;
let shouldStop = false;

// CẤU HÌNH TỐI ƯU
const CONCURRENCY_LIMIT = 50;
const MAX_LOG_LINES = 100;

// Mặc định lưu tại thư mục chạy (Current Working Directory)
let currentOutputDir = process.cwd();
outputDirDisplay.value = currentOutputDir;

// Hàm lấy đường dẫn file đầy đủ
function getSuccessFilePath() {
    return path.join(currentOutputDir, 'success_token.txt');
}
function getErrorFilePath() {
    return path.join(currentOutputDir, 'error_token.txt');
}

// Khởi tạo file nếu chưa có
function initFiles() {
    if (!fs.existsSync(getSuccessFilePath())) fs.writeFileSync(getSuccessFilePath(), '');
    if (!fs.existsSync(getErrorFilePath())) fs.writeFileSync(getErrorFilePath(), '');
}
initFiles();

// Xử lý chọn thư mục
btnChooseDir.addEventListener('click', async () => {
    const dirPath = await ipcRenderer.invoke('dialog:openDirectory');
    if (dirPath) {
        currentOutputDir = dirPath;
        outputDirDisplay.value = currentOutputDir;
        initFiles(); // Tạo file mới ở thư mục mới nếu chưa có
        log(`Đã thay đổi thư mục lưu sang: ${currentOutputDir}`, 'normal');
    }
});

startBtn.addEventListener('click', startRenewal);
stopBtn.addEventListener('click', () => {
    shouldStop = true;
    log('Đang gửi lệnh dừng... vui lòng đợi các luồng hiện tại hoàn tất.', 'error');
});
clearBtn.addEventListener('click', () => { logArea.innerHTML = ''; resetStats(); });

// Cập nhật số lượng khi nhập liệu
accountInput.addEventListener('input', () => {
    const lines = accountInput.value.trim().split('\n').filter(l => l.trim());
    totalCountSpan.innerText = lines.length;
});

btnOpenSuccess.addEventListener('click', () => shell.openPath(getSuccessFilePath()));
btnOpenError.addEventListener('click', () => shell.openPath(getErrorFilePath()));

checkExpireBtn.addEventListener('click', checkExpiration);
saveExpireBtn.addEventListener('click', saveExpiringAccounts);
exportDaysBtn.addEventListener('click', exportDaysRemaining);

hideTableBtn.addEventListener('click', () => {
    expiryTableContainer.style.display = 'none';
});

// Gắn sự kiện lọc bảng
const applyTableFilter = () => {
    const filterValue = filterTableSelect.value;
    console.log('Filter button clicked, value:', filterValue);
    log(`🖱️ Bấm nút Lọc - Giá trị chọn: ${filterValue}`, 'normal');

    if (lastCheckResults.length === 0) {
        log('⚠️ Chưa có dữ liệu để lọc. Hãy nhấn "Kiểm tra hết hạn" trước!', 'error');
        return;
    }

    renderFilteredTable(lastCheckResults);
};

if (filterTableSelect) filterTableSelect.addEventListener('change', applyTableFilter);
if (btnFilterTable) btnFilterTable.addEventListener('click', applyTableFilter);

function parseDate(dateStr) {
    if (!dateStr) return null;
    let format = dateFormatSelect.value; // 'dm' hoặc 'md'
    const parts = dateStr.trim().split(' ');

    // Tách ngày tháng năm (hỗ trợ cả / và -)
    const dateParts = parts[0].split(/[/-]/);
    if (dateParts.length < 3) return null;

    let v1 = parseInt(dateParts[0], 10);
    let v2 = parseInt(dateParts[1], 10);
    let year = parseInt(dateParts[2], 10);
    if (year < 100) year += 2000;

    let day, month;

    // Tự động sửa lỗi nếu chọn nhầm định dạng
    // Nếu v1 > 12 -> Chắc chắn v1 là ngày, v2 là tháng
    if (v1 > 12) {
        day = v1;
        month = v2 - 1;
    }
    // Nếu v2 > 12 -> Chắc chắn v2 là ngày, v1 là tháng
    else if (v2 > 12) {
        day = v2;
        month = v1 - 1;
    }
    // Nếu cả hai đều <= 12, tuân theo định dạng người dùng chọn
    else {
        if (format === 'md') {
            month = v1 - 1;
            day = v2;
        } else {
            day = v1;
            month = v2 - 1;
        }
    }

    let hour = 0, min = 0, sec = 0;
    if (parts[1]) {
        const timeParts = parts[1].split(':');
        hour = parseInt(timeParts[0] || 0, 10);
        min = parseInt(timeParts[1] || 0, 10);
        sec = parseInt(timeParts[2] || 0, 10);
    }

    const d = new Date(year, month, day, hour, min, sec);
    return isNaN(d.getTime()) ? null : d;
}

function resetStats() {
    totalCountSpan.innerText = '0';
    successCountSpan.innerText = '0';
    failCountSpan.innerText = '0';
}

function log(message, type = 'normal') {
    const div = document.createElement('div');
    div.classList.add('log-entry', type);
    div.innerText = `[${new Date().toLocaleTimeString()}] ${message}`;
    logArea.appendChild(div);

    if (logArea.childElementCount > MAX_LOG_LINES) {
        logArea.removeChild(logArea.firstChild);
    }

    logArea.scrollTop = logArea.scrollHeight;
}

async function startRenewal() {
    if (isRunning) return;

    const text = accountInput.value.trim();
    if (!text) {
        alert('Vui lòng nhập danh sách tài khoản!');
        return;
    }

    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    if (lines.length === 0) return;

    isRunning = true;
    shouldStop = false;

    startBtn.disabled = true;
    stopBtn.disabled = false;
    accountInput.disabled = true;
    btnChooseDir.disabled = true; // Khóa chọn thư mục khi đang chạy

    let successCount = 0;
    let failCount = 0;
    totalCountSpan.innerText = lines.length;

    log(`🚀 Bắt đầu xử lý ${lines.length} tài khoản...`, 'normal');
    log(`📂 Lưu file tại: ${currentOutputDir}`, 'normal');

    // Mở Stream với đường dẫn hiện tại
    const successStream = fs.createWriteStream(getSuccessFilePath(), { flags: 'a', encoding: 'utf8' });
    const errorStream = fs.createWriteStream(getErrorFilePath(), { flags: 'a', encoding: 'utf8' });

    const queue = [...lines];
    const workers = [];

    const worker = async (workerId) => {
        while (queue.length > 0 && !shouldStop) {
            const line = queue.shift();
            if (!line) break;

            const parts = line.split('|');

            if (parts.length < 5) {
                failCount++;
                failCountSpan.innerText = failCount;
                errorStream.write(`${line}|Sai định dạng\n`);
                continue;
            }

            const [email, pass, refreshToken, clientId, oldDate] = parts;

            try {
                const newTokens = await renewToken(clientId, refreshToken);

                const newRefreshToken = newTokens.refresh_token || refreshToken;
                const renewDate = new Date().toLocaleString();
                const outputLine = `${email}|${pass}|${newRefreshToken}|${clientId}|${oldDate}|${renewDate}`;

                successStream.write(outputLine + '\n');
                successCount++;
                successCountSpan.innerText = successCount;

            } catch (error) {
                let errorMsg = error.message;
                if (error.response && error.response.data) {
                    errorMsg = JSON.stringify(error.response.data);
                }

                const renewDate = new Date().toLocaleString();
                const errorOutput = `${email}|${pass}|${refreshToken}|${clientId}|${oldDate}|${renewDate}|ERROR: ${errorMsg}`;

                errorStream.write(errorOutput + '\n');
                failCount++;
                failCountSpan.innerText = failCount;
                log(`❌ Fail: ${email} - ${errorMsg}`, 'error');
            }
        }
    };

    for (let i = 0; i < CONCURRENCY_LIMIT; i++) {
        workers.push(worker(i));
    }

    await Promise.all(workers);

    successStream.end();
    errorStream.end();

    isRunning = false;
    startBtn.disabled = false;
    stopBtn.disabled = true;
    accountInput.disabled = false;
    btnChooseDir.disabled = false;
    log(`🏁 Đã hoàn thành! Thành công: ${successCount}, Lỗi: ${failCount}`, 'normal');
}

async function renewToken(clientId, refreshToken) {
    const params = new URLSearchParams();
    params.append('client_id', clientId);
    params.append('refresh_token', refreshToken);
    params.append('grant_type', 'refresh_token');

    const response = await axios.post('https://login.live.com/oauth20_token.srf', params, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000
    });

    return response.data;
}

async function checkExpiration() {
    const text = accountInput.value.trim();
    if (!text) {
        alert('Vui lòng nhập danh sách tài khoản!');
        return;
    }

    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    const now = new Date();

    log(`🔍 Đang kiểm tra ${lines.length} tài khoản (Hạn định: ${EXPIRY_DAYS} ngày)...`, 'normal');

    let expiredCount = 0;
    let soonExpiredCount = 0;
    let validCount = 0;

    lastCheckResults = []; // Reset dữ liệu lưu trữ
    lines.forEach(line => {
        const parts = line.split('|');
        const email = parts[0] || 'Unknown';
        const colIdx = (parseInt(dateColumnIndexInput.value, 10) || 5) - 1;
        const dateStr = parts[colIdx] || parts[parts.length - 1];
        const startDate = parseDate(dateStr);

        if (!startDate || isNaN(startDate.getTime())) return;

        const expiryDate = new Date(startDate.getTime() + (EXPIRY_DAYS * 24 * 60 * 60 * 1000));
        const diffTime = expiryDate.getTime() - now.getTime();
        const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        let statusClass = 'expiry-good';
        if (diffDays <= 0) {
            expiredCount++;
            statusClass = 'expiry-expired';
        } else if (diffDays <= WARNING_THRESHOLD) {
            soonExpiredCount++;
            statusClass = 'expiry-warning';
        } else {
            validCount++;
        }

        lastCheckResults.push({ email, diffDays, statusClass });
    });

    renderFilteredTable(lastCheckResults);
    expiryTableContainer.style.display = 'block'; // Hiện bảng

    log(`📊 Kết quả: ${expiredCount} đã hết hạn, ${soonExpiredCount} sắp hết hạn (<= ${WARNING_THRESHOLD} ngày), ${validCount} còn hạn.`, 'normal');
}

function renderFilteredTable(data) {
    if (!data) return;
    const filter = filterTableSelect.value;
    expiryTableBody.innerHTML = '';

    const filtered = data.filter(item => {
        if (filter === 'all') return true;
        if (filter === 'expired') return item.diffDays <= 0;
        const days = parseInt(filter, 10);
        return item.diffDays <= days;
    });

    log(`🔍 Đang lọc bảng: ${filter} (Tìm thấy ${filtered.length}/${data.length} kết quả)`, 'normal');

    filtered.forEach(item => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="border-right: 1px solid #dee2e6;">${item.email}</td>
            <td class="${item.statusClass}">${item.diffDays <= 0 ? 'Đã hết hạn' : item.diffDays + ' ngày'}</td>
        `;
        expiryTableBody.appendChild(tr);
    });
}

async function saveExpiringAccounts() {
    const text = accountInput.value.trim();
    if (!text) return;

    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    const now = new Date();
    const expiringSoonFile = path.join(currentOutputDir, 'expiring_soon.txt');

    const expiringLines = lines.filter(line => {
        const parts = line.split('|');
        const colIdx = (parseInt(dateColumnIndexInput.value, 10) || 5) - 1;
        const dateStr = parts[colIdx] || parts[parts.length - 1];
        const startDate = parseDate(dateStr);
        if (!startDate || isNaN(startDate.getTime())) return false;

        const expiryDate = new Date(startDate.getTime() + (EXPIRY_DAYS * 24 * 60 * 60 * 1000));
        const diffDays = (expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
        return diffDays <= WARNING_THRESHOLD; // Bao gồm cả đã hết hạn
    });

    if (expiringLines.length === 0) {
        alert(`Không có tài khoản nào sắp hết hạn (<= ${WARNING_THRESHOLD} ngày).`);
        return;
    }

    fs.writeFileSync(expiringSoonFile, expiringLines.join('\n') + '\n', 'utf8');
    log(`💾 Đã lưu ${expiringLines.length} tài khoản vào: ${expiringSoonFile}`, 'normal');
    shell.openPath(expiringSoonFile);
}

async function exportDaysRemaining() {
    const text = accountInput.value.trim();
    if (!text) return;

    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    const now = new Date();
    const exportFile = path.join(currentOutputDir, 'days_remaining.txt');
    const colIdx = (parseInt(dateColumnIndexInput.value, 10) || 5) - 1;

    log(`📤 Đang tính toán hạn dùng cho ${lines.length} tài khoản...`, 'normal');

    const resultLines = lines.map(line => {
        const parts = line.split('|');
        const email = parts[0] || 'Unknown';
        const dateStr = parts[colIdx] || parts[parts.length - 1];
        const startDate = parseDate(dateStr);

        if (!startDate || isNaN(startDate.getTime())) {
            return `${email}|Không xác định được ngày`;
        }

        const expiryDate = new Date(startDate.getTime() + (EXPIRY_DAYS * 24 * 60 * 60 * 1000));
        const diffTime = expiryDate.getTime() - now.getTime();
        const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

        return `${email}|${diffDays} ngày`;
    });

    fs.writeFileSync(exportFile, resultLines.join('\n') + '\n', 'utf8');
    log(`💾 Đã xuất danh sách vào: ${exportFile}`, 'normal');
    shell.openPath(exportFile);
}
