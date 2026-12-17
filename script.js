const supabaseClient = window.supabaseClient;

const TABLES = {
    orders: "work_orders",
    assets: "assets",
    pms: "pms_tasks",
    projects: "projects",
    vendors: "vendors",
    safety: "safety_equipment"
};

const cache = {
    orders: [],
    assets: [],
    pms: [],
    projects: [],
    vendors: [],
    safety: []
};

let passwordResolver = null;
let presenceChannel = null;
let realtimeChannels = [];
let realtimeRefreshTimer = null;
let realtimeFallbackTimer = null;
let safetyFallbackTimer = null;
let realtimeRefreshInProgress = false;
let barcodeStream = null;
let barcodeDetector = null;
let barcodeScanFrame = null;
let barcodeScanTarget = "assets";
let dataInitializationPromise = null;
let dataRenderPromise = null;
const tableLoadSequence = Object.fromEntries(
    Object.keys(TABLES).map(key => [key, 0])
);
let authStateListenerRegistered = false;
let eventHandlersRegistered = false;
let appInitialized = false;

const getElement = id => document.getElementById(id);

const BUDGET_TABLE = "budget_expenditures";
const BUDGET_MONTHS = [
    { label: "Jan", field: "expense_jan" },
    { label: "Feb", field: "expense_feb" },
    { label: "Mar", field: "expense_mar" },
    { label: "Apr", field: "expense_apr" },
    { label: "May", field: "expense_may" },
    { label: "Jun", field: "expense_jun" },
    { label: "Jul", field: "expense_jul" },
    { label: "Aug", field: "expense_aug" },
    { label: "Sep", field: "expense_sep" },
    { label: "Oct", field: "expense_oct" },
    { label: "Nov", field: "expense_nov" },
    { label: "Dec", field: "expense_dec" }
];
const BUDGET_SELECT_COLUMNS = [
    "id", "line_item", "expenditure_type", "approved_budget", "expenses", "budget_year",
    ...BUDGET_MONTHS.map(month => month.field)
].join(", ");
const BUDGET_DEFAULT_TYPES = {
    PMS: "OPEX",
    "Minor Repairs": "OPEX",
    "System Furniture": "CAPEX",
    "Light Fixtures": "CAPEX",
    "Live Plants": "OPEX",
    "Unforeseen Expenses": "OPEX",
    Regulatory: "OPEX"
};

let budgetData = [];
let budgetLoadSequence = 0;

function getSelectedBudgetYear() {
    const year = Number(getElement("budget-year-select")?.value);
    return Number.isInteger(year) ? year : new Date().getFullYear();
}

function setupBudgetYearOptions() {
    const selector = getElement("budget-year-select");
    if (!selector) return;

    const currentYear = new Date().getFullYear();
    selector.innerHTML = Array.from({ length: 21 }, (_, index) => currentYear - 10 + index)
        .map(year => `<option value="${year}">${year}</option>`)
        .join("");
    selector.value = String(currentYear);
}

function formatBudgetAmount(value) {
    return Number(value || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function setBudgetStatus(message, isError = false) {
    const status = getElement("budget-status");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", isError);
}

async function loadBudgetData() {
    const requestSequence = ++budgetLoadSequence;
    const year = getSelectedBudgetYear();
    const { data, error } = await supabaseClient
        .from(BUDGET_TABLE)
        .select(BUDGET_SELECT_COLUMNS)
        .eq("budget_year", year)
        .order("line_item");

    if (requestSequence !== budgetLoadSequence) return;

    if (error) {
        console.error("Unable to load budget expenditures:", error);
        const statusMessage = error.code === "PGRST205"
            ? "Supabase can't find the budget_expenditures table. Run budget-expenditures.sql in your Supabase SQL Editor, then refresh the page."
                        : error.code === "42703"
                ? "The budget_expenditures table is missing required year or monthly expense columns. Run the updated budget-expenditures.sql in your Supabase SQL Editor, then refresh the page."
                : "Could not load budget data. Check the Supabase table and authenticated access policies.";
        setBudgetStatus(statusMessage, true);
        return;
    }

        budgetData = (data || []).map(row => {
        const monthly = Object.fromEntries(BUDGET_MONTHS.map(month => [
            month.field,
            Math.max(0, Number(row[month.field]) || 0)
        ]));
        const monthlyTotal = Object.values(monthly).reduce((sum, amount) => sum + amount, 0);

        return {
            id: row.id,
            lineItem: row.line_item,
            type: row.expenditure_type === "CAPEX" ? "CAPEX" : "OPEX",
            approved: Math.max(0, Number(row.approved_budget) || 0),
            // Keep legacy annual expenses visible if monthly values have not been migrated yet.
            expenses: monthlyTotal || Math.max(0, Number(row.expenses) || 0),
            monthly,
            year: Number(row.budget_year)
        };
    });
    setBudgetStatus("");
    renderBudget();
}

function renderBudget() {
    const body = getElement("budget-table-body");
    const chart = getElement("budget-expense-chart");
    if (!body || !chart) return;

        const totals = {
        CAPEX: { approved: 0, expenses: 0 },
        OPEX: { approved: 0, expenses: 0 }
    };
    const monthlyTotals = Object.fromEntries(BUDGET_MONTHS.map(month => [month.field, 0]));
    budgetData.forEach(item => {
        totals[item.type].approved += item.approved;
        totals[item.type].expenses += item.expenses;
        BUDGET_MONTHS.forEach(month => {
            monthlyTotals[month.field] += item.monthly?.[month.field] || 0;
        });
    });
    const maxValue = Math.max(1, ...budgetData.flatMap(item => [item.approved, item.expenses]));

    body.innerHTML = budgetData.map((item, index) => {
                const savings = item.approved - item.expenses;
        const percent = item.approved > 0 ? `${(item.expenses / item.approved * 100).toFixed(1)}%` : "—";
        const safeId = escapeHtml(item.id);
        const safeName = escapeHtml(item.lineItem);
        const monthInputs = BUDGET_MONTHS.map((month, monthIndex) => {
            const inputId = `budget-${month.field}-${index}`;
            return `<td><label class="budget-input-label" for="${inputId}">${safeName} ${month.label} expenses</label><input class="budget-number-input budget-month-input" id="${inputId}" data-budget-id="${safeId}" data-budget-field="${month.field}" type="number" min="0" step="0.01" value="${item.monthly?.[month.field] || 0}" aria-label="${safeName} ${month.label} expenses"></td>`;
        }).join("");
        return `<tr>
            <td><input class="budget-line-item-input" data-budget-id="${safeId}" data-budget-field="lineItem" value="${safeName}" aria-label="Line item name"></td>
            <td><select class="budget-type-select" data-budget-id="${safeId}" data-budget-field="type" aria-label="${safeName} expenditure type"><option value="CAPEX" ${item.type === "CAPEX" ? "selected" : ""}>CAPEX</option><option value="OPEX" ${item.type === "OPEX" ? "selected" : ""}>OPEX</option></select></td>
            <td><label class="budget-input-label" for="budget-approved-${index}">Approved budget</label><input class="budget-number-input" id="budget-approved-${index}" data-budget-id="${safeId}" data-budget-field="approved" type="number" min="0" step="0.01" value="${item.approved}" aria-label="${safeName} approved budget"></td>
            ${monthInputs}
            <td>${formatBudgetAmount(item.expenses)}</td>
            <td class="${item.approved > 0 && item.expenses > item.approved ? "budget-over" : "budget-saving"}">${percent}</td>
            <td class="${savings < 0 ? "budget-over" : "budget-saving"}">${formatBudgetAmount(savings)}</td>
            <td><button type="button" class="budget-delete-button" data-budget-delete="${safeId}" aria-label="Delete ${safeName}">Delete</button></td>
        </tr>`;
    }).join("");

        const foot = getElement("budget-table-foot");
    if (foot) {
        const approved = totals.CAPEX.approved + totals.OPEX.approved;
        const expenses = totals.CAPEX.expenses + totals.OPEX.expenses;
        const monthlyCells = BUDGET_MONTHS.map(month => `<th>${formatBudgetAmount(monthlyTotals[month.field])}</th>`).join("");
        const percent = approved > 0 ? `${(expenses / approved * 100).toFixed(1)}%` : "—";
        foot.innerHTML = `<tr><th>Total</th><th></th><th>${formatBudgetAmount(approved)}</th>${monthlyCells}<th>${formatBudgetAmount(expenses)}</th><th>${percent}</th><th class="${approved < expenses ? "budget-over" : "budget-saving"}">${formatBudgetAmount(approved - expenses)}</th><th></th></tr>`;
    }

    ["CAPEX", "OPEX"].forEach(type => {
        const approved = totals[type].approved;
        const expenses = totals[type].expenses;
        const percentage = approved > 0 ? `${(expenses / approved * 100).toFixed(1)}% of approved budget` : "— of approved budget";
        getElement(`${type.toLowerCase()}-total-approved`).textContent = formatBudgetAmount(approved);
        getElement(`${type.toLowerCase()}-total-expenses`).textContent = formatBudgetAmount(expenses);
        getElement(`${type.toLowerCase()}-total-savings`).textContent = formatBudgetAmount(approved - expenses);
        getElement(`${type.toLowerCase()}-expense-percent`).textContent = percentage;
    });

    chart.innerHTML = budgetData.length ? budgetData.map(item => {
        const safeName = escapeHtml(item.lineItem);
        const approvedWidth = Math.max(item.approved ? 2 : 0, item.approved / maxValue * 100);
        const expensesWidth = Math.max(item.expenses ? 2 : 0, item.expenses / maxValue * 100);
                const percent = item.approved > 0 ? `${(item.expenses / item.approved * 100).toFixed(1)}% of approved` : "— of approved";
        return `<div class="budget-chart-row">
            <span class="budget-chart-label">${safeName}<small>${item.type} · ${percent}</small></span>
            <div class="budget-chart-bars" aria-label="${item.type} ${safeName}: approved ${formatBudgetAmount(item.approved)}, expenses ${formatBudgetAmount(item.expenses)}">
                <div class="budget-bar approved-bar" style="width:${approvedWidth}%"></div>
                <div class="budget-bar expenses-bar" style="width:${expensesWidth}%"></div>
            </div>
        </div>`;
            }).join("") : `<p class="budget-help">No budget line items for ${getSelectedBudgetYear()} yet. Add a line item below to get started.</p>`;
}

async function saveBudgetValue(event) {
    const input = event.target.closest(".budget-number-input, .budget-type-select, .budget-line-item-input");
    if (!input) return;

    const row = budgetData.find(item => item.id === input.dataset.budgetId);
    if (!row) return;

    const field = input.dataset.budgetField;
    let value;
    if (field === "lineItem") {
        value = input.value.trim();
        if (!value) {
            input.value = row.lineItem;
            setBudgetStatus("Line item name cannot be empty.", true);
            return;
        }
    } else if (field === "type") {
        value = input.value === "CAPEX" ? "CAPEX" : "OPEX";
    } else {
        value = Math.max(0, Number(input.value) || 0);
        input.value = value;
    }

    const monthly = { ...(row.monthly || {}) };
    if (BUDGET_MONTHS.some(month => month.field === field)) {
        monthly[field] = value;
    }
    const expenses = BUDGET_MONTHS.reduce((sum, month) => sum + (monthly[month.field] || 0), 0);
    const updated = {
        line_item: field === "lineItem" ? value : row.lineItem,
        expenditure_type: field === "type" ? value : row.type,
        approved_budget: field === "approved" ? value : row.approved,
        expenses,
        updated_at: new Date().toISOString()
    };
    if (BUDGET_MONTHS.some(month => month.field === field)) {
        updated[field] = value;
    }

    const { error } = await supabaseClient
        .from(BUDGET_TABLE)
        .update(updated)
        .eq("id", row.id);

    if (error) {
        console.error("Unable to save budget line item:", error);
        setBudgetStatus(error.code === "23505" ? "A line item with that name already exists." : `Unable to save changes: ${error.message}`, true);
        renderBudget();
        return;
    }

    row.lineItem = updated.line_item;
    row.type = updated.expenditure_type;
    row.approved = updated.approved_budget;
    row.monthly = monthly;
    row.expenses = expenses;
    setBudgetStatus("Budget changes saved.");
    renderBudget();
}

async function deleteBudgetLineItem(event) {
    const button = event.target.closest("[data-budget-delete]");
    if (!button) return;

    const row = budgetData.find(item => item.id === button.dataset.budgetDelete);
    if (!row) return;

    button.disabled = true;
    const user = await requireLogin();
    if (!user) {
        button.disabled = false;
        return;
    }

    const authorized = await requireAdminPassword(`delete the "${row.lineItem}" line item`);
    if (!authorized || !window.confirm(`Delete the "${row.lineItem}" line item? This cannot be undone.`)) {
        button.disabled = false;
        return;
    }

    const { error } = await supabaseClient
        .from(BUDGET_TABLE)
        .delete()
        .eq("id", row.id);

    if (error) {
        console.error("Unable to delete budget line item:", error);
        setBudgetStatus(`Unable to delete line item: ${error.message}`, true);
        button.disabled = false;
        return;
    }

    budgetData = budgetData.filter(item => item.id !== row.id);
    setBudgetStatus(`"${row.lineItem}" was deleted.`);
    renderBudget();
}

async function addBudgetLineItem(event) {
    event.preventDefault();
    const nameInput = getElement("new-budget-line-item");
    const typeInput = getElement("new-budget-line-type");
    const lineItem = nameInput?.value.trim();
    if (!lineItem) {
        nameInput?.focus();
        return;
    }

    const type = typeInput?.value === "CAPEX" ? "CAPEX" : (BUDGET_DEFAULT_TYPES[lineItem] || "OPEX");
    const { data, error } = await supabaseClient
        .from(BUDGET_TABLE)
        .insert({ line_item: lineItem, expenditure_type: type, approved_budget: 0, expenses: 0, budget_year: getSelectedBudgetYear() })
        .select(BUDGET_SELECT_COLUMNS)
        .single();

    if (error) {
        console.error("Unable to add budget line item:", error);
        setBudgetStatus(error.code === "23505" ? "That line item already exists." : `Unable to add line item: ${error.message}`, true);
        return;
    }

        if (Number(data.budget_year) === getSelectedBudgetYear()) {
        const monthly = Object.fromEntries(BUDGET_MONTHS.map(month => [month.field, 0]));
        budgetData.push({
            id: data.id,
            lineItem: data.line_item,
            type: data.expenditure_type,
            approved: Number(data.approved_budget) || 0,
            expenses: 0,
            monthly,
            year: Number(data.budget_year)
        });
    }
    nameInput.value = "";
    setBudgetStatus("New line item added and saved to Supabase.");
    renderBudget();
}

async function initializeBudget() {
    setupBudgetYearOptions();
    await loadBudgetData();
}



function playNotificationSound(type = "success") {
    const AudioContext = window.AudioContext || window.webkitAudioContext;

    if (!AudioContext) {
        return;
    }

    try {
        const context = new AudioContext();
        const tones = {
            reminder: [440, 660],
            save: [660, 880],
            delete: [520, 360],
            success: [660, 880]
        };
        const frequencies = tones[type] || tones.success;
        const start = context.currentTime;

        frequencies.forEach((frequency, index) => {
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            const toneStart = start + index * 0.12;

            oscillator.type = "sine";
            oscillator.frequency.value = frequency;
            gain.gain.setValueAtTime(0.0001, toneStart);
            gain.gain.exponentialRampToValueAtTime(0.12, toneStart + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, toneStart + 0.18);

            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start(toneStart);
            oscillator.stop(toneStart + 0.2);
        });

        setTimeout(() => context.close(), 600);
    } catch (error) {
        console.warn("Notification sound unavailable:", error);
    }
}

function getToday() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
}

function escapeHtml(value) {
    const element = document.createElement("div");
    element.textContent = value ?? "";
    return element.innerHTML;
}

function openModal(id) {
    getElement(id)?.classList.add("open");
}

function closeModal(id) {
    getElement(id)?.classList.remove("open");

    if (id === "barcode-scanner-modal") {
        stopBarcodeScanner();
    }

    if (id === "admin-password-modal" && passwordResolver) {
        passwordResolver(false);
        passwordResolver = null;
    }
}

function showNotification(message) {
    const notification = getElement("app-notification");

    if (!notification) {
        alert(message);
        return;
    }

    notification.textContent = message;
    notification.classList.add("visible");
    clearTimeout(showNotification.timer);
    showNotification.timer = setTimeout(() => {
        notification.classList.remove("visible");
    }, 4500);
}

function getStatusBadge(status) {
    let className = "pending";

    if (
        status === "Done" ||
        status === "Completed" ||
        status === "Operational" ||
        status === "Primary Vendor"
    ) {
        className = "completed";
    } else if (status === "In Progress") {
        className = "progress";
    } else if (status === "Out of Service" || status === "Failed") {
        className = "cancelled";
    }

    return `
        <span class="status-badge ${className}">
            ${escapeHtml(status)}
        </span>
    `;
}

async function getCurrentUser() {
    if (!supabaseClient?.auth) {
        return null;
    }

    const {
        data: { user }
    } = await supabaseClient.auth.getUser();

    return user;
}

async function requireLogin() {
    const user = await getCurrentUser();

    if (!user) {
        alert("Please log in first.");
        return null;
    }

    return user;
}

async function loadTable(key) {
    const requestNumber = ++tableLoadSequence[key];
    const { data, error } = await supabaseClient
        .from(TABLES[key])
        .select("*")
        .order("created_at", { ascending: false });

    if (error) {
        console.error(`Unable to load ${key}:`, error);
        if (key === "safety") {
            showNotification("Unable to refresh safety equipment. Showing the last loaded records.");
            return cache[key];
        }
        alert(`Unable to load ${key}. Check your Supabase table and policies.`);
        cache[key] = [];
        return [];
    }

    // Ignore an older request that finished after a newer refresh.
    if (requestNumber === tableLoadSequence[key]) {
        cache[key] = data || [];
    }

    return cache[key];
}

async function loadAllData() {
    await Promise.all(
        Object.keys(TABLES).map(key => loadTable(key))
    );
}

async function saveRecord(
    key,
    record,
    originalId = "",
    reload = true,
    showError = true
) {
    const user = await requireLogin();

    if (!user) {
        return false;
    }

    const recordToSave = {
        ...record,
        user_id: user.id,
        updated_at: new Date().toISOString()
    };

    let result;

    if (originalId) {
        result = await supabaseClient
            .from(TABLES[key])
            .update(recordToSave)
            .eq("id", originalId)
            .select("id");
    } else {
        result = await supabaseClient
            .from(TABLES[key])
            .insert(recordToSave);
    }

    if (result.error) {
        console.error(result.error);
        if (showError) {
            alert(result.error.message);
        }
        return false;
    }

    if (originalId && !result.data?.length) {
        const message = `No ${key} record was updated. Check that the record exists and your Supabase update policy allows this account to edit it.`;
        console.warn(message, originalId);
        if (showError) {
            alert(message);
        }
        return false;
    }

    playNotificationSound("save");

    if (reload) {
        await loadTable(key);
    }

    return true;
}

async function deleteRecord(key, id) {
    const user = await requireLogin();

    if (!user) {
        return false;
    }

    const { error } = await supabaseClient
        .from(TABLES[key])
        .delete()
        .eq("id", id);

    if (error) {
        console.error(error);
        alert(error.message);
        return false;
    }

    playNotificationSound("delete");
    await loadTable(key);
    return true;
}

function createId(prefix, rows, digits = 5, startingNumber = 0) {
    const numbers = rows
        .map(row => {
            const match = String(row.id || "")
                .match(new RegExp(`^${prefix}(\\d+)$`));

            return match ? Number(match[1]) : startingNumber;
        });

    const nextNumber = Math.max(startingNumber, ...numbers) + 1;

    return `${prefix}${String(nextNumber).padStart(digits, "0")}`;
}

function createWorkOrderId() {
    return createId("WO-", cache.orders, 5, 0);
}

function createPmsId() {
    return createId("PMS-", cache.pms, 5, 0);
}

function createProjectId() {
    return createId("ARC", cache.projects, 5, 79999);
}

function createAssetTag() {
    // Asset tags use six digits and begin at ARCPH50001.
    return createId("ARCPH", cache.assets, 5, 50000);
}

function createVendorId() {
    return createId("VEN-", cache.vendors, 4, 1000);
}

function createSafetyEquipmentId() {
    return createId("SE-", cache.safety, 4, 0);
}

function requireAdminPassword(action = "continue") {
    return new Promise(resolve => {
        passwordResolver = resolve;

        const text = getElement("password-action-text");
        const password = getElement("admin-password");
        const error = getElement("password-error");

        if (text) {
            text.textContent = `Confirm authorization to ${action}.`;
        }

        if (password) {
            password.value = "";
        }

        if (error) {
            error.style.display = "none";
        }

        openModal("admin-password-modal");

        setTimeout(() => password?.focus(), 50);
    });
}

async function confirmAdminPassword(event) {
    event.preventDefault();

    const password = getElement("admin-password");
    const error = getElement("password-error");
    const user = await getCurrentUser();

    if (!password?.value || !user?.email) {
        if (error) {
            error.textContent = "Enter the administrator password to continue.";
            error.style.display = "block";
        }
        password?.focus();
        return;
    }

    const { error: authError } = await supabaseClient.auth.signInWithPassword({
        email: user.email,
        password: password.value
    });

    if (authError) {
        if (error) {
            error.textContent = "Incorrect administrator password.";
            error.style.display = "block";
        }
        password.select();
        return;
    }

    const resolve = passwordResolver;
    passwordResolver = null;
    closeModal("admin-password-modal");
    playNotificationSound("delete");
    resolve?.(true);
}

function updateNavigationNotifications() {
    const openOrders = cache.orders.filter(order =>
        order.status === "Pending" ||
        order.status === "In Progress"
    ).length;

    const openPms = cache.pms.filter(task =>
        task.status !== "Done"
    ).length;

    const counts = {
        "dashboard-count": openOrders + openPms,
        "projects-count": cache.projects.filter(project =>
            ["Planned", "In Progress", "On Hold"].includes(project.status)
        ).length,
        "assets-count": cache.assets.filter(asset =>
            ["Attention Needed", "Out of Service"].includes(asset.status)
        ).length,
        "safety-equipment-count": cache.safety.filter(item =>
            item.status !== "Passed"
        ).length,
        "vendors-count": cache.vendors.filter(vendor =>
            vendor.status === "Inactive"
        ).length
    };

    const submenuTargets = {
        "pms-view": openPms,
        "work-orders-view": openOrders
    };

    Object.entries(submenuTargets).forEach(([target, count]) => {
        const menuItem = document.querySelector(
            `.submenu li[data-target="${target}"]`
        );

        if (!menuItem) {
            return;
        }

        let counter = menuItem.querySelector(".nav-count");

        if (!counter) {
            counter = document.createElement("span");
            counter.className = "nav-count";
            menuItem.appendChild(counter);
        }

        counter.textContent = count;
        counter.classList.toggle("visible", count > 0);
    });

    Object.entries(counts).forEach(([id, count]) => {
        const element = getElement(id);

        if (element) {
            element.textContent = count;
            element.classList.toggle("visible", count > 0);
        }
    });
}

function setupFacilitiesSubmenuViews() {
    if (getElement("pms-view")) {
        return;
    }

    const dashboard = getElement("dashboard-view");
    const projects = getElement("projects-view");
    const main = document.querySelector(".main-content");

    const calendarPanel = dashboard
        ?.querySelector(".calendar-toolbar")
        ?.closest(".panel");

    const workspace = dashboard?.querySelector(".workspace");

    if (!calendarPanel || !workspace || !main || !projects) {
        return;
    }

    const pmsView = document.createElement("div");
    pmsView.id = "pms-view";
    pmsView.className = "view-section";
    pmsView.appendChild(calendarPanel);

    const ordersView = document.createElement("div");
    ordersView.id = "work-orders-view";
    ordersView.className = "view-section";
    ordersView.appendChild(workspace);

    main.insertBefore(pmsView, projects);
    main.insertBefore(ordersView, projects);
}

function setupNavigation() {
    const expirationOption = getElement("safety-equipment-expiration-option");
    if (expirationOption) {
        expirationOption.onchange = updateSafetyExpirationInput;
    }

    document
        .querySelectorAll(".sidebar-menu li[data-target]")
        .forEach(item => {
            item.onclick = event => {
                event.stopPropagation();

                const facilitiesMenu = document.querySelector(".has-submenu");
                const facilitiesSubmenu = facilitiesMenu?.querySelector(".submenu");
                if (!item.closest(".submenu")) {
                    facilitiesSubmenu?.classList.add("is-hidden");
                    facilitiesMenu?.classList.remove("active");
                }

                document
                    .querySelectorAll(".sidebar-menu [data-target], .view-section")
                    .forEach(element => element.classList.remove("active"));

                item.classList.add("active");

                const target = getElement(item.dataset.target);

                if (target) {
                    target.classList.add("active");
                }

                const title = [...item.childNodes]
                    .filter(node => node.nodeType === Node.TEXT_NODE)
                    .map(node => node.textContent.trim())
                    .join(" ")
                    .trim();

                if (title) {
                    getElement("page-title").textContent = title;
                }

                if (item.dataset.target === "pms-view") {
                    renderCalendar();
                }

                if (item.dataset.target === "safety-equipment-view") {
                    loadTable("safety").then(() => {
                        renderSafetyEquipment();
                        updateNavigationNotifications();
                        showSafetyExpirationReminder();
                    });
                }
            };
        });

    const facilitiesMenu = document.querySelector(".has-submenu");
    const facilitiesLabel = facilitiesMenu?.querySelector(".menu-label");
    const submenu = facilitiesMenu?.querySelector(".submenu");

    facilitiesLabel?.addEventListener("click", event => {
        event.stopPropagation();

        document
            .querySelectorAll(".sidebar-menu [data-target], .view-section")
            .forEach(element => element.classList.remove("active"));

        facilitiesMenu.classList.add("active");
        getElement("dashboard-view")?.classList.add("active");
        submenu?.classList.remove("is-hidden");
        getElement("page-title").textContent = "Facilities Management";
    });
}

async function handleLogin(event) {
    event.preventDefault();

    const emailInput = getElement("login-username");
    const passwordInput = getElement("login-password");
    const errorElement = getElement("login-error");
    const submitButton = event.currentTarget.querySelector('button[type="submit"]');
    const email = emailInput?.value.trim() || "";
    const password = passwordInput?.value || "";

    if (errorElement) {
        errorElement.classList.remove("visible");
    }

    if (!email || !password) {
        if (errorElement) {
            errorElement.textContent = "Enter your email address and password.";
            errorElement.classList.add("visible");
        }
        return;
    }

    if (!supabaseClient?.auth) {
        if (errorElement) {
            errorElement.textContent = "Login service is unavailable. Refresh the page and try again.";
            errorElement.classList.add("visible");
        }
        return;
    }

    submitButton && (submitButton.disabled = true);

    try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
            email,
            password
        });

        if (error || !data?.user) {
            if (errorElement) {
                errorElement.textContent = error?.message || "Invalid email or password.";
                errorElement.classList.add("visible");
            }
            passwordInput?.select();
            return;
        }

        sessionStorage.setItem("fms_logged_in", "true");
        sessionStorage.setItem("fms_current_user", data.user.email || email);
        sessionStorage.setItem("fms_current_role", "Administrator");

        showApplication(data.user);
        await startPresence(data.user);
        await initializeData();
    } catch (error) {
        console.error("Login failed:", error);
        if (errorElement) {
            errorElement.textContent = "Unable to contact the login service. Check your connection and try again.";
            errorElement.classList.add("visible");
        }
    } finally {
        if (submitButton) {
            submitButton.disabled = false;
        }
    }
}

async function logout() {
    await unsubscribeFromChanges();
    await stopPresence();
    await supabaseClient.auth.signOut();

    appInitialized = false;
    dataInitializationPromise = null;
    sessionStorage.clear();

    getElement("login-form")?.reset();

    const loginUsername = getElement("login-username");
    const loginPassword = getElement("login-password");

    if (loginUsername) loginUsername.value = "";
    if (loginPassword) loginPassword.value = "";
    getElement("login-error")?.classList.remove("visible");
    updateSignedInAccount(null);
    
    getElement("login-screen")?.classList.remove("hidden");
    getElement("login-screen")?.style.setProperty("display", "flex");
    document.querySelector(".sidebar")?.style.setProperty("display", "none");
    document.querySelector(".main-content")?.style.setProperty("display", "none");

    getElement("login-username")?.focus();
}

function updateSignedInAccount(user) {
    const account = getElement("signed-in-account");

    if (account) {
        account.textContent = user?.email || "—";
    }
}

function renderActiveUsers(users = []) {
    const count = getElement("active-users-count");
    const list = getElement("active-users-list");

    if (!count || !list) {
        return;
    }

    const uniqueUsers = [...new Map(
        users
            .filter(user => user?.email)
            .map(user => [user.id || user.email, user])
    ).values()].sort((a, b) => a.email.localeCompare(b.email));

    count.textContent = uniqueUsers.length;
    list.innerHTML = uniqueUsers.length
        ? uniqueUsers.map(user => `
            <div class="active-user">● ${escapeHtml(user.email)}</div>
        `).join("")
        : "<div class=\"active-user\">No active users</div>";
}

async function startPresence(user) {
    if (!user || presenceChannel) {
        return;
    }

    presenceChannel = supabaseClient.channel("fms-active-users", {
        config: { presence: { key: user.id } }
    });

    const updateUsers = () => {
        const state = presenceChannel.presenceState();
        const users = Object.values(state).flat();
        renderActiveUsers(users);
    };

    presenceChannel
        .on("presence", { event: "sync" }, updateUsers)
        .on("presence", { event: "join" }, updateUsers)
        .on("presence", { event: "leave" }, updateUsers);

    presenceChannel.subscribe(async status => {
        if (status === "SUBSCRIBED") {
            const { error } = await presenceChannel.track({
                id: user.id,
                email: user.email || "Unknown account"
            });

            if (error) {
                console.error("Unable to publish active-user presence:", error);
            }
        }
    });
}

async function stopPresence() {
    if (!presenceChannel) {
        return;
    }

    await presenceChannel.untrack();
    await supabaseClient.removeChannel(presenceChannel);
    presenceChannel = null;
    renderActiveUsers([]);
}

function showApplication(user = null) {
    getElement("login-screen")?.classList.add("hidden");
    updateSignedInAccount(user);


    const sidebar = document.querySelector(".sidebar");
    const main = document.querySelector(".main-content");

    if (sidebar) {
        sidebar.style.display = "";
    }

    if (main) {
        main.style.display = "";
    }

    getElement("login-error")?.classList.remove("visible");
}

async function addOrder(event) {
    event.preventDefault();

    const form = event.target;
    const submitButton = form.querySelector(
        'button[type="submit"], button:not([type])'
    );

    if (submitButton?.disabled) {
        return;
    }

    const order = {
        id: createWorkOrderId(),
        location: getElement("location").value.trim(),
        category: getElement("category").value,
        priority: getElement("priority").value,
        description: getElement("description").value.trim(),
        reported: getElement("date-reported").value,
        completed: null,
        status: "Pending"
    };

    if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = "Saving...";
    }

    form.closest(".modal")?.classList.remove("open");

    try {
        const saved = await saveRecord("orders", order, "", false);

        if (!saved) {
            return;
        }

        form.reset();
        getElement("date-reported").value = getToday();

        // Refresh only work orders so the form is immediately reusable.
        await loadTable("orders");
        renderOrders();
        updateNavigationNotifications();
    } catch (error) {
        console.error("Unable to save work order:", error);
        alert("Unable to save the work order. Please try again.");
    } finally {
        if (submitButton) {
            submitButton.disabled = false;
            submitButton.textContent = "Dispatch";
        }
    }
}

function renderOrders() {
    const body = document.querySelector("#work-orders-table tbody");

    if (!body) {
        return;
    }

    const search = (
        getElement("order-search")?.value || ""
    ).toLowerCase();

    body.textContent = "";

    const matchingOrders = cache.orders.filter(order =>
    Object.values(order)
        .join(" ")
        .toLowerCase()
        .includes(search)
);

const ordersToDisplay = search
    ? matchingOrders
    : matchingOrders.slice(0, 10);

ordersToDisplay.forEach(order => {
            const row = document.createElement("tr");

            row.innerHTML = `
                <td>${escapeHtml(order.id)}</td>
                <td>${escapeHtml(order.location)}</td>
                <td>${escapeHtml(order.category)}</td>
                <td>${escapeHtml(order.priority)}</td>
                <td>${escapeHtml(order.description)}</td>
                <td>${escapeHtml(order.reported)}</td>
                <td>${escapeHtml(order.completed || "")}</td>
                <td>${getStatusBadge(order.status)}</td>
                <td>
                    <button class="btn-action btn-primary order-edit"
                        data-id="${escapeHtml(order.id)}">
                        Edit
                    </button>
                    <button class="btn-action btn-danger order-delete"
                        data-id="${escapeHtml(order.id)}">
                        Delete
                    </button>
                </td>
            `;

            body.appendChild(row);
        });

    body.querySelectorAll(".order-edit").forEach(button => {
        button.onclick = () => editWorkOrder(button.dataset.id);
    });

    body.querySelectorAll(".order-delete").forEach(button => {
        button.onclick = async () => {
            const authorized = await requireAdminPassword(
                "delete this work order"
            );

            if (
                authorized &&
                confirm("Delete this maintenance work order?")
            ) {
                await deleteRecord("orders", button.dataset.id);
                await renderAll();
            }
        };
    });
}

function createWorkOrderEditModal() {
    if (getElement("work-order-edit-modal")) {
        return;
    }

    const modal = document.createElement("div");
    modal.id = "work-order-edit-modal";
    modal.className = "modal";

    modal.innerHTML = `
        <div class="modal-content">
            <div class="modal-header">
                <h2>Edit Work Order</h2>
                <button type="button" class="modal-close">&times;</button>
            </div>

            <form id="work-order-edit-form">
                <input type="hidden" id="edit-order-id">

                <div class="form-group">
                    <label>Location / Building Zone</label>
                    <input id="edit-order-location" required>
                </div>

                <div class="form-group">
                    <label>Category</label>
                    <select id="edit-order-category" required>
                        <option>HVAC</option>
                        <option>Plumbing</option>
                        <option>Electrical</option>
                        <option>Structural</option>
                        <option>Janitorial</option>
                        <option>Other Office Equipment</option>
                        <option>System Furniture</option>
                    </select>
                </div>

                <div class="form-group">
                    <label>Priority</label>
                    <select id="edit-order-priority" required>
                        <option>Low</option>
                        <option>Medium</option>
                        <option>High</option>
                    </select>
                </div>

                <div class="form-group">
                    <label>Description</label>
                    <textarea id="edit-order-description" required></textarea>
                </div>

                <div class="form-group">
                    <label>Date Reported</label>
                    <input type="date" id="edit-order-reported" required>
                </div>

                <div class="form-group">
                    <label>Date Completed</label>
                    <input type="date" id="edit-order-completed">
                </div>

                <div class="form-group">
                    <label>Status</label>
                    <select id="edit-order-status" required>
                        <option>Pending</option>
                        <option>In Progress</option>
                        <option>Completed</option>
                        <option>Cancelled</option>
                    </select>
                </div>

                <button class="btn-submit">Save Work Order</button>
            </form>
        </div>
    `;

    document.body.appendChild(modal);

    modal.querySelector(".modal-close").onclick = () =>
        modal.classList.remove("open");

    modal.querySelector("form").onsubmit = async event => {
        event.preventDefault();

        const id = getElement("edit-order-id").value;

        const order = {
            id,
            location: getElement("edit-order-location").value.trim(),
            category: getElement("edit-order-category").value,
            priority: getElement("edit-order-priority").value,
            description: getElement("edit-order-description").value.trim(),
            reported: getElement("edit-order-reported").value,
            completed: getElement("edit-order-completed").value || null,
            status: getElement("edit-order-status").value
        };

        if (await saveRecord("orders", order, id)) {
            modal.classList.remove("open");
            await renderAll();
        }
    };
}

function editWorkOrder(id) {
    const order = cache.orders.find(item => item.id === id);

    if (!order) {
        return;
    }

    getElement("edit-order-id").value = order.id;
    getElement("edit-order-location").value = order.location || "";
    getElement("edit-order-category").value = order.category || "";
    getElement("edit-order-priority").value = order.priority || "";
    getElement("edit-order-description").value = order.description || "";
    getElement("edit-order-reported").value = order.reported || "";
    getElement("edit-order-completed").value = order.completed || "";
    getElement("edit-order-status").value = order.status || "";

    openModal("work-order-edit-modal");
}

function renderAssets() {
    const body = document.querySelector("#assets-table tbody");
    const search = (getElement("asset-search")?.value || "").toLowerCase();

    if (!body) {
        return;
    }

    body.textContent = "";

    cache.assets
        .filter(asset =>
            Object.values(asset)
                .join(" ")
                .toLowerCase()
                .includes(search)
        )
        .forEach(asset => {
            const row = document.createElement("tr");

            row.innerHTML = `
                <td>${escapeHtml(asset.id)}</td>
                <td><strong>${escapeHtml(asset.name)}</strong></td>
                <td>${escapeHtml(asset.location)}</td>
                <td>${getStatusBadge(asset.status)}</td>
                <td>${escapeHtml(asset.remarks || "")}</td>
                <td>${escapeHtml(asset.inspected)}</td>
                <td>
                    <button class="btn-action btn-primary"
                        data-edit-asset="${escapeHtml(asset.id)}">
                        Edit
                    </button>
                    <button class="btn-action btn-danger"
                        data-delete-asset="${escapeHtml(asset.id)}">
                        Delete
                    </button>
                </td>
            `;

            body.appendChild(row);
        });

    body.querySelectorAll("[data-edit-asset]").forEach(button => {
        button.onclick = () => editAsset(button.dataset.editAsset);
    });

    body.querySelectorAll("[data-delete-asset]").forEach(button => {
        button.onclick = async () => {
            const authorized = await requireAdminPassword("delete this asset");

            if (authorized && confirm("Delete this asset?")) {
                await deleteRecord("assets", button.dataset.deleteAsset);
                await renderAll();
            }
        };
    });
}

function editAsset(id = "") {
    const asset = cache.assets.find(item => item.id === id);

    getElement("asset-modal-title").textContent =
        asset ? "Update Asset" : "Register New Asset";

    getElement("asset-id").value = asset?.id || "";
    getElement("asset-tag").value = asset?.id || createAssetTag();
    getElement("asset-name").value = asset?.name || "";
    getElement("asset-location").value = asset?.location || "";
    getElement("asset-status").value = asset?.status || "";
    getElement("asset-remarks").value = asset?.remarks || "";
    getElement("asset-inspected").value = asset?.inspected || "";

    openModal("asset-modal");
}

function openBarcodeRecord(target, code) {
    const value = String(code || "").trim();
    const isSafety = target === "safety";
    const records = isSafety ? cache.safety : cache.assets;
    const record = records.find(item =>
        String(item.id || "").trim().toLowerCase() === value.toLowerCase()
    );
    const search = getElement(
        isSafety ? "safety-equipment-search" : "asset-search"
    );

    if (search) {
        search.value = value;
    }

    if (isSafety) {
        renderSafetyEquipment();
        editSafetyEquipment(record?.id || "");
        if (!record) {
            getElement("safety-equipment-tag").value = value;
        }
    } else {
        renderAssets();
        editAsset(record?.id || "");
        if (!record) {
            getElement("asset-tag").value = value;
        }
    }

    if (!record) {
        showNotification(`Barcode “${value}” is not registered. Complete the form to add it.`);
    }
}

window.openBarcodeRecord = openBarcodeRecord;

async function saveAsset(event) {
    event.preventDefault();

    const originalId = getElement("asset-id").value;
    const enteredTag = getElement("asset-tag").value.trim();
    const id = enteredTag || originalId || createAssetTag();

    if (cache.assets.some(asset => asset.id === id && asset.id !== originalId)) {
        alert("That asset tag is already in use.");
        return;
    }

    const asset = {
        id,
        name: getElement("asset-name").value.trim(),
        location: getElement("asset-location").value.trim(),
        status: getElement("asset-status").value,
        remarks: getElement("asset-remarks").value.trim(),
        inspected: getElement("asset-inspected").value
    };

    if (await saveRecord("assets", asset, originalId)) {
        closeModal("asset-modal");
        event.target.reset();
        await renderAll();
    }
}

function normalizeInspectionMonth(month) {
    if (!month) {
        return "";
    }

    // Supabase date columns require a complete YYYY-MM-DD value.
    return /^\d{4}-\d{2}$/.test(month)
        ? `${month}-01`
        : month;
}

function getInspectionMonthValue(month) {
    return String(month || "").slice(0, 7);
}

function getInspectionMonthLabel(month) {
    const monthValue = getInspectionMonthValue(month);

    if (!monthValue) {
        return "Not scheduled";
    }

    const date = new Date(`${monthValue}-01T00:00:00`);
    return Number.isNaN(date.getTime())
        ? monthValue
        : date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function getInspectionDateForMonth(month, existingDate = "") {
    const monthValue = getInspectionMonthValue(month);
    const dateValue = String(existingDate || "").slice(0, 10);

    if (!monthValue) {
        return "";
    }

    // Preserve a saved inspection date only when it belongs to this month.
    if (dateValue.startsWith(`${monthValue}-`)) {
        return dateValue;
    }

    // A newly selected month must never inherit today's date. Use the first
    // day of the selected month as the initial inspection date.
    return `${monthValue}-01`;
}

function getSafetyInspectionHistory(item) {
    let history = item?.inspection_history;

    if (typeof history === "string") {
        try {
            history = JSON.parse(history);
        } catch (error) {
            history = {};
        }
    }

    history = history && typeof history === "object" ? { ...history } : {};

    // Use browser storage as a fallback when the optional database column is
    // not available. This also keeps the calendar history visible immediately.
    if (item?.id) {
        try {
            const localHistory = JSON.parse(
                localStorage.getItem(`fms-safety-history-${item.id}`) || "{}"
            );
            history = { ...localHistory, ...history };
        } catch (error) {
            console.warn("Unable to read local inspection history:", error);
        }
    }

    // The core columns are updated before the optional history column. Always
    // overlay the current inspection fields so a delayed/missing history
    // update cannot leave the displayed status stale.
    const legacyMonth = getInspectionMonthValue(item?.inspection_month);
    if (legacyMonth) {
        const currentActivity = history[legacyMonth] || {};
        history[legacyMonth] = {
            ...currentActivity,
            inspected: item.inspected || currentActivity.inspected || "",
            status: item.status || currentActivity.status || "",
            remarks: item.remarks || currentActivity.remarks || ""
        };
    }

    return history;
}

function getLatestSafetyInspection(item) {
    const history = getSafetyInspectionHistory(item);
    const entries = Object.entries(history)
        .map(([month, activity]) => ({
            month,
            inspected: String(activity?.inspected || "").slice(0, 10),
            status: activity?.status || "",
            remarks: activity?.remarks || ""
        }))
        .filter(entry => entry.inspected);

    // Include the record's current inspection fields even if monthly history
    // exists but was not saved with the same date (older records/imports).
    const savedDate = String(item?.inspected || "").slice(0, 10);
    if (savedDate && !entries.some(entry => entry.inspected === savedDate)) {
        entries.push({
            month: getInspectionMonthValue(item?.inspection_month) || savedDate.slice(0, 7),
            inspected: savedDate,
            status: item?.status || "",
            remarks: item?.remarks || ""
        });
    }

    entries.sort((a, b) => a.inspected.localeCompare(b.inspected));
    return entries[entries.length - 1] || {
        month: getInspectionMonthValue(item?.inspection_month),
        inspected: "",
        status: item?.status || "",
        remarks: item?.remarks || ""
    };
}

function getSafetyCalendarYear() {
    const input = getElement("safety-calendar-year");
    const year = Number(input?.value);

    return Number.isInteger(year) && year >= 1 && year <= 9999
        ? year
        : new Date().getFullYear();
}

function getSafetyMonthCalendar(item) {
    const history = getSafetyInspectionHistory(item);
    const calendarYear = getSafetyCalendarYear();
    const yearValue = String(calendarYear).padStart(4, "0");
    const months = Array.from({ length: 12 }, (_, index) => {
        const month = `${yearValue}-${String(index + 1).padStart(2, "0")}`;
        const activity = history[month] || {};
        const date = activity.inspected || "";
        const status = activity.status || "";

        return `
            <button type="button"
                class="inspection-month ${date ? "inspected" : ""}"
                data-safety-month="${escapeHtml(item.id)}"
                data-month="${month}"
                title="${date ? `Inspected ${date}${status ? ` · ${status}` : ""}` : "Record inspection for this month"}">
                <span>${new Date(`${month}-01T00:00:00`).toLocaleDateString("en-US", { month: "short" })}</span>
                <small>${date ? escapeHtml(date) : "—"}</small>
            </button>
        `;
    }).join("");

    return `<div class="inspection-calendar">
        <div class="inspection-calendar-year">${yearValue}</div>
        <div class="inspection-month-grid">${months}</div>
    </div>`;
}

function openSafetyInspection(id, month) {
    const item = cache.safety.find(record => record.id === id);

    if (!item) {
        return;
    }

    editSafetyEquipment(id, month);
}

function getUpcomingSafetyExpirations() {
    const todayValue = getToday();
    const today = new Date(`${todayValue}T00:00:00Z`);
    const cutoff = new Date(today);
    cutoff.setUTCDate(cutoff.getUTCDate() + 30);

    return cache.safety
        .map(item => {
            const date = String(item.expiration_date || "").slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                return null;
            }

            const expiration = new Date(`${date}T00:00:00Z`);
            if (Number.isNaN(expiration.getTime()) || expiration.toISOString().slice(0, 10) !== date || expiration > cutoff) {
                return null;
            }

            return { ...item, expirationDate: date, daysRemaining: Math.round((expiration - today) / 86400000) };
        })
        .filter(Boolean)
        .sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));
}

function showSafetyExpirationReminder() {
    const items = getUpcomingSafetyExpirations();
    const list = getElement("safety-expiration-list");

    if (!items.length || !list) {
        return;
    }

    list.innerHTML = items.map(item => {
        const timing = item.daysRemaining < 0
            ? `Expired ${Math.abs(item.daysRemaining)} day${Math.abs(item.daysRemaining) === 1 ? "" : "s"} ago`
            : item.daysRemaining === 0
                ? "Expires today"
                : `Expires in ${item.daysRemaining} day${item.daysRemaining === 1 ? "" : "s"}`;

        return `<div class="reminder-item">
            <strong>${escapeHtml(item.name)} (${escapeHtml(item.id)})</strong><br>
            ${escapeHtml(item.type)} · ${escapeHtml(item.location)}<br>
            ${escapeHtml(item.expirationDate)} — ${escapeHtml(timing)}
        </div>`;
    }).join("");

    openModal("safety-expiration-modal");
    playNotificationSound("reminder");
}

function updateSafetyExpirationInput() {
    const option = getElement("safety-equipment-expiration-option");
    const dateInput = getElement("safety-equipment-expiration");
    const dateGroup = getElement("safety-expiration-date-group");
    const noExpiration = option?.value === "na";

    if (dateInput) {
        dateInput.required = !noExpiration;
        dateInput.disabled = noExpiration;
        if (noExpiration) dateInput.value = "";
    }

    if (dateGroup) {
        dateGroup.hidden = noExpiration;
    }
}

function renderSafetyEquipment() {
    const body = document.querySelector("#safety-equipment-table tbody");
    const search = (getElement("safety-equipment-search")?.value || "").toLowerCase();

    if (!body) {
        return;
    }

    body.textContent = "";

    cache.safety
        .filter(item => Object.values(item).join(" ").toLowerCase().includes(search))
        .sort((a, b) => String(a.id || "").localeCompare(
            String(b.id || ""),
            undefined,
            { numeric: true, sensitivity: "base" }
        ))
        .forEach(item => {
            const latestInspection = getLatestSafetyInspection(item);
            const row = document.createElement("tr");
            row.innerHTML = `
                <td>${escapeHtml(item.id)}</td>
                <td>${escapeHtml(item.type)}</td>
                <td><strong>${escapeHtml(item.name)}</strong></td>
                <td>${escapeHtml(item.location)}</td>
                <td>${escapeHtml(item.expiration_date || "N/A")}</td>
                <td>${escapeHtml(getInspectionMonthLabel(latestInspection.month))}</td>
                <td>${escapeHtml(latestInspection.inspected)}</td>
                <td>${latestInspection.status ? getStatusBadge(latestInspection.status) : ""}</td>
                <td>${escapeHtml(latestInspection.remarks)}</td>
                <td>${getSafetyMonthCalendar(item)}</td>
                <td>
                    <button class="btn-action btn-primary" data-edit-safety="${escapeHtml(item.id)}">Edit</button>
                    <button class="btn-action btn-danger" data-delete-safety="${escapeHtml(item.id)}">Delete</button>
                </td>
            `;
            body.appendChild(row);
        });

    body.querySelectorAll("[data-edit-safety]").forEach(button => {
        button.onclick = () => editSafetyEquipment(button.dataset.editSafety);
    });

    body.querySelectorAll("[data-safety-month]").forEach(button => {
        button.onclick = () => openSafetyInspection(
            button.dataset.safetyMonth,
            button.dataset.month
        );
    });

    body.querySelectorAll("[data-delete-safety]").forEach(button => {
        button.onclick = async () => {
            const authorized = await requireAdminPassword("delete this safety equipment record");
            if (authorized && confirm("Delete this safety equipment record?")) {
                await deleteRecord("safety", button.dataset.deleteSafety);
                await renderAll();
            }
        };
    });
}

function updateInspectionDateForSelectedMonth(preserveExistingDate = true) {
    const monthInput = getElement("safety-equipment-month");
    const inspectedInput = getElement("safety-equipment-inspected");
    const month = getInspectionMonthValue(monthInput?.value);

    if (!monthInput || !inspectedInput) {
        return;
    }

    if (!month) {
        inspectedInput.value = "";
        inspectedInput.min = "";
        inspectedInput.max = "";
        return;
    }

    const [year, monthNumber] = month.split("-").map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    const firstDate = `${month}-01`;
    const lastDate = `${month}-${String(lastDay).padStart(2, "0")}`;

    inspectedInput.min = firstDate;
    inspectedInput.max = lastDate;

    // Keep a saved date only when it belongs to the month currently shown.
    // Otherwise, start the modal on the first date of the selected month.
    inspectedInput.value = getInspectionDateForMonth(
        month,
        preserveExistingDate ? inspectedInput.value : ""
    );
}

function editSafetyEquipment(id = "", selectedMonth = "") {
    const item = cache.safety.find(record => record.id === id);
    const savedMonth = getInspectionMonthValue(item?.inspection_month);
    const month = getInspectionMonthValue(selectedMonth || savedMonth);
    const history = getSafetyInspectionHistory(item);
    const activity = history[month] || {};

    getElement("safety-equipment-id").value = item?.id || "";
    getElement("safety-equipment-tag").value = item?.id || createSafetyEquipmentId();
    getElement("safety-equipment-type").value = item?.type || "";
    getElement("safety-equipment-name").value = item?.name || "";
    getElement("safety-equipment-location").value = item?.location || "";
    const hasExpiration = Boolean(item?.expiration_date && item.expiration_date !== "N/A");
    getElement("safety-equipment-expiration-option").value = item
        ? (hasExpiration ? "date" : "na")
        : "";
    getElement("safety-equipment-expiration").value = hasExpiration
        ? String(item.expiration_date).slice(0, 10)
        : "";
    updateSafetyExpirationInput();
    getElement("safety-equipment-month").value = month;
    getElement("safety-equipment-inspected").value = activity.inspected || "";
    const lastInspectionDate = getLatestSafetyInspection(item).inspected;
    getElement("safety-equipment-last-inspected").value =
        lastInspectionDate || "No inspection recorded";

    // Set the value, min, and max before opening the modal so the native date
    // picker opens on the selected inspection month, not on the current month.
    updateInspectionDateForSelectedMonth(true);

    getElement("safety-equipment-status").value = activity.status || "";
    getElement("safety-equipment-remarks").value = activity.remarks || "";

    const removeButton = getElement("remove-safety-inspection");
    const hasInspection = Boolean(
        activity.inspected || activity.status || activity.remarks
    );
    if (removeButton) {
        removeButton.hidden = !item || !month || !hasInspection;
        removeButton.onclick = () => removeSafetyInspection(item.id, month);
    }

    openModal("safety-equipment-modal");
}

async function removeSafetyInspection(id, month) {
    const item = cache.safety.find(record => record.id === id);
    const inspectionMonth = getInspectionMonthValue(month);

    if (!item || !inspectionMonth) {
        return;
    }

    const history = getSafetyInspectionHistory(item);
    const activity = history[inspectionMonth];
    if (!activity || !(activity.inspected || activity.status || activity.remarks)) {
        return;
    }

    const authorized = await requireAdminPassword("remove this month's safety inspection");
    if (!authorized || !confirm(`Remove the ${getInspectionMonthLabel(inspectionMonth)} inspection for ${item.id}?`)) {
        return;
    }

    delete history[inspectionMonth];

    const remaining = Object.entries(history)
        .filter(([, entry]) => entry && (entry.inspected || entry.status || entry.remarks))
        .sort(([monthA], [monthB]) => monthB.localeCompare(monthA));
    const [latestMonth, latestActivity] = remaining[0] || ["", {}];
    const updatedItem = {
        ...item,
        inspection_month: latestMonth ? normalizeInspectionMonth(latestMonth) : null,
        inspected: latestActivity.inspected || null,
        status: latestActivity.status || "",
        remarks: latestActivity.remarks || ""
    };

    if (!await saveRecord("safety", updatedItem, id, false, true)) {
        return;
    }

    const cacheIndex = cache.safety.findIndex(record => record.id === id);
    if (cacheIndex >= 0) {
        cache.safety[cacheIndex] = updatedItem;
    }

    try {
        localStorage.setItem(`fms-safety-history-${id}`, JSON.stringify(history));
    } catch (storageError) {
        console.warn("Unable to update local inspection history:", storageError);
    }

    const { error: historyError } = await supabaseClient
        .from(TABLES.safety)
        .update({ inspection_history: history })
        .eq("id", id);
    if (historyError && !historyError.message?.includes("inspection_history")) {
        console.warn("Unable to save inspection history:", historyError);
    }

    closeModal("safety-equipment-modal");
    await loadTable("safety");
    renderSafetyEquipment();
    updateNavigationNotifications();
}

async function saveSafetyEquipment(event) {
    event.preventDefault();
    const originalId = getElement("safety-equipment-id").value;
    const enteredId = getElement("safety-equipment-tag").value.trim();
    const id = enteredId || originalId || createSafetyEquipmentId();
    const normalizedId = id.toLowerCase();

    // Check the local cache first for a quick response, ignoring letter case.
    const duplicateInCache = cache.safety.some(item =>
        String(item.id || "").trim().toLowerCase() === normalizedId &&
        item.id !== originalId
    );

    if (duplicateInCache) {
        showNotification(`Barcode ID “${id}” already exists. Enter a unique barcode ID.`);
        getElement("safety-equipment-tag")?.focus();
        return;
    }

    // Query Supabase as well so records created by another user are detected.
    if (!originalId || id.toLowerCase() !== originalId.toLowerCase()) {
        const { data: existing, error: duplicateCheckError } = await supabaseClient
            .from(TABLES.safety)
            .select("id")
            .ilike("id", id)
            .limit(1);

        if (duplicateCheckError) {
            console.error("Unable to check safety equipment barcode ID:", duplicateCheckError);
            showNotification("Unable to verify the barcode ID. Please try again.");
            return;
        }

        if (existing?.length) {
            showNotification(`Barcode ID “${id}” already exists. Enter a unique barcode ID.`);
            getElement("safety-equipment-tag")?.focus();
            return;
        }
    }

    const inspectionMonth = getInspectionMonthValue(
        getElement("safety-equipment-month").value
    );
    const item = {
        id,
        type: getElement("safety-equipment-type").value,
        name: getElement("safety-equipment-name").value.trim(),
        location: getElement("safety-equipment-location").value.trim(),
        expiration_date: getElement("safety-equipment-expiration-option").value === "na"
            ? "N/A"
            : getElement("safety-equipment-expiration").value,
        inspection_month: normalizeInspectionMonth(inspectionMonth),
        inspected: getElement("safety-equipment-inspected").value,
        status: getElement("safety-equipment-status").value,
        remarks: getElement("safety-equipment-remarks").value.trim()
    };

    // Save the core safety-equipment fields first. This keeps saving compatible
    // with databases that do not have the optional inspection_history column.
    const existingItem = cache.safety.find(record => record.id === originalId);
    const history = getSafetyInspectionHistory(existingItem);
    history[inspectionMonth] = {
        inspected: item.inspected,
        status: item.status,
        remarks: item.remarks
    };

    const saved = await saveRecord("safety", item, originalId, false, true);

    if (saved) {
        // Update the local cache immediately so the new status is visible even
        // if the database replica or realtime event is briefly delayed.
        const cacheIndex = cache.safety.findIndex(record => record.id === originalId);
        const savedItem = { ...item, updated_at: new Date().toISOString() };

        if (cacheIndex >= 0) {
            cache.safety[cacheIndex] = {
                ...cache.safety[cacheIndex],
                ...savedItem
            };
        } else {
            cache.safety.unshift(savedItem);
        }

        // Preserve monthly activity locally when the optional database column is
        // unavailable. If the column exists, also persist it in Supabase.
        const historyKey = `fms-safety-history-${id}`;
        try {
            localStorage.setItem(historyKey, JSON.stringify(history));
        } catch (storageError) {
            console.warn("Unable to cache inspection history locally:", storageError);
        }

        // Paint the updated month from the optimistic cache before making the
        // optional history-column request, so the calendar never waits on it.
        renderSafetyEquipment();
        updateNavigationNotifications();
        closeModal("safety-equipment-modal");
        event.target.reset();

        const { error: historyError } = await supabaseClient
            .from(TABLES.safety)
            .update({ inspection_history: history })
            .eq("id", id);

        // A missing optional column is expected on older schemas; do not show
        // it as a save error because the core record was already saved.
        if (historyError && !historyError.message?.includes("inspection_history")) {
            console.warn("Unable to save inspection history:", historyError);
        }

        // Re-fetch the committed row so the tracker reflects the database state.
        await loadTable("safety");
        renderSafetyEquipment();
        updateNavigationNotifications();
    }
}

function renderProjects() {
    const body = document.querySelector("#projects-table tbody");

    if (!body) {
        return;
    }

    body.textContent = "";

    cache.projects.forEach(project => {
        const row = document.createElement("tr");

        row.innerHTML = `
            <td>${escapeHtml(project.id)}</td>
            <td>${escapeHtml(project.name)}</td>
            <td>${escapeHtml(project.manager)}</td>
            <td>${escapeHtml(project.start)}</td>
            <td>${escapeHtml(project.target)}</td>
            <td>${getStatusBadge(project.status)}</td>
            <td>
                <button class="btn-action btn-primary"
                    data-edit-project="${escapeHtml(project.id)}">
                    Edit
                </button>
                <button class="btn-action btn-danger"
                    data-delete-project="${escapeHtml(project.id)}">
                    Delete
                </button>
            </td>
        `;

        body.appendChild(row);
    });

    body.querySelectorAll("[data-edit-project]").forEach(button => {
        button.onclick = () => editProject(button.dataset.editProject);
    });

    body.querySelectorAll("[data-delete-project]").forEach(button => {
        button.onclick = async () => {
            const authorized = await requireAdminPassword(
                "delete this project"
            );

            if (authorized && confirm("Delete this project?")) {
                await deleteRecord("projects", button.dataset.deleteProject);
                await renderAll();
            }
        };
    });
}

function editProject(id = "") {
    const project = cache.projects.find(item => item.id === id);

    getElement("project-id").value = project?.id || "";
    getElement("project-name").value = project?.name || "";
    getElement("project-manager").value = project?.manager || "";
    getElement("project-start").value = project?.start || "";
    getElement("project-target").value = project?.target || "";
    getElement("project-status").value = project?.status || "";

    openModal("project-modal");
}

async function saveProject(event) {
    event.preventDefault();

    const originalId = getElement("project-id").value;
    const project = {
        id: originalId || createProjectId(),
        name: getElement("project-name").value.trim(),
        manager: getElement("project-manager").value.trim(),
        start: getElement("project-start").value,
        target: getElement("project-target").value,
        status: getElement("project-status").value
    };

    if (await saveRecord("projects", project, originalId)) {
        closeModal("project-modal");
        event.target.reset();
        await renderAll();
    }
}

function renderVendors() {
    const body = document.querySelector("#vendors-table tbody");

    if (!body) {
        return;
    }

    body.textContent = "";

    cache.vendors.forEach(vendor => {
        const row = document.createElement("tr");

        row.innerHTML = `
            <td>${escapeHtml(vendor.id)}</td>
            <td>${escapeHtml(vendor.company)}</td>
            <td>${escapeHtml(vendor.specialization)}</td>
            <td>${escapeHtml(vendor.contact)}</td>
            <td>${escapeHtml(vendor.phone)}</td>
            <td>${getStatusBadge(vendor.status)}</td>
            <td>
                <button class="btn-action btn-primary"
                    data-edit-vendor="${escapeHtml(vendor.id)}">
                    Edit
                </button>
                <button class="btn-action btn-danger"
                    data-delete-vendor="${escapeHtml(vendor.id)}">
                    Delete
                </button>
            </td>
        `;

        body.appendChild(row);
    });

    body.querySelectorAll("[data-edit-vendor]").forEach(button => {
        button.onclick = () => editVendor(button.dataset.editVendor);
    });

    body.querySelectorAll("[data-delete-vendor]").forEach(button => {
        button.onclick = async () => {
            const authorized = await requireAdminPassword(
                "delete this vendor"
            );

            if (authorized && confirm("Delete this vendor?")) {
                await deleteRecord("vendors", button.dataset.deleteVendor);
                await renderAll();
            }
        };
    });
}

function editVendor(id = "") {
    const vendor = cache.vendors.find(item => item.id === id);

    getElement("vendor-record-id").value = vendor?.id || "";
    getElement("vendor-id").value = vendor?.id || "";
    getElement("vendor-company").value = vendor?.company || "";
    getElement("vendor-specialization").value = vendor?.specialization || "";
    getElement("vendor-contact").value = vendor?.contact || "";
    getElement("vendor-phone").value = vendor?.phone || "";
    getElement("vendor-status").value = vendor?.status || "";

    openModal("vendor-modal");
}

async function saveVendor(event) {
    event.preventDefault();

    const originalId = getElement("vendor-record-id").value;
    const id = getElement("vendor-id").value.trim() || createVendorId();

    if (
        cache.vendors.some(vendor =>
            vendor.id === id && vendor.id !== originalId
        )
    ) {
        alert("That Vendor ID is already in use.");
        return;
    }

    const vendor = {
        id,
        company: getElement("vendor-company").value.trim(),
        specialization: getElement("vendor-specialization").value.trim(),
        contact: getElement("vendor-contact").value.trim(),
        phone: getElement("vendor-phone").value.trim(),
        status: getElement("vendor-status").value
    };

    if (await saveRecord("vendors", vendor, originalId)) {
        closeModal("vendor-modal");
        event.target.reset();
        await renderAll();
    }
}

function setupBudgetTablePanning() {
    const tableWrap = getElement("budget-table-wrap");

    if (!tableWrap || tableWrap.dataset.panReady === "true") {
        return;
    }

    tableWrap.dataset.panReady = "true";

    let startX = 0;
    let startScrollLeft = 0;
    let isDragging = false;
    let movedDuringDrag = false;

    tableWrap.addEventListener("pointerdown", event => {
        if (event.pointerType !== "mouse" || event.button !== 0 ||
            event.target.closest("input, select, button, a, textarea")) {
            return;
        }

        startX = event.clientX;
        startScrollLeft = tableWrap.scrollLeft;
        isDragging = true;
        movedDuringDrag = false;
        tableWrap.classList.add("is-panning");
    });

    tableWrap.addEventListener("pointermove", event => {
        if (!isDragging) return;

        const distance = event.clientX - startX;
        if (Math.abs(distance) > 5 && !movedDuringDrag) {
            movedDuringDrag = true;
            tableWrap.setPointerCapture?.(event.pointerId);
        }

        if (movedDuringDrag) {
            event.preventDefault();
            tableWrap.scrollLeft = startScrollLeft - distance;
        }
    });

    const stopPanning = () => {
        isDragging = false;
        tableWrap.classList.remove("is-panning");
        if (movedDuringDrag) {
            setTimeout(() => { movedDuringDrag = false; }, 0);
        }
    };

    tableWrap.addEventListener("pointerup", stopPanning);
    tableWrap.addEventListener("pointercancel", stopPanning);
    tableWrap.addEventListener("click", event => {
        if (!movedDuringDrag) return;
        event.preventDefault();
        event.stopPropagation();
        movedDuringDrag = false;
    }, true);
}

function setupSafetyTablePanning() {

    const tableWrap = getElement("safety-equipment-table-wrap");

    if (!tableWrap || tableWrap.dataset.panReady === "true") {
        return;
    }

    tableWrap.dataset.panReady = "true";

    let startX = 0;
    let startScrollLeft = 0;
    let isDragging = false;
    let movedDuringDrag = false;

    tableWrap.addEventListener("pointerdown", event => {
        if (event.pointerType !== "mouse" || event.button !== 0) {
            return;
        }

        startX = event.clientX;
        startScrollLeft = tableWrap.scrollLeft;
        isDragging = true;
        movedDuringDrag = false;
        tableWrap.classList.add("is-panning");
    });

    tableWrap.addEventListener("pointermove", event => {
        if (!isDragging) {
            return;
        }

        const distance = event.clientX - startX;

        if (Math.abs(distance) > 5 && !movedDuringDrag) {
            movedDuringDrag = true;
            tableWrap.setPointerCapture?.(event.pointerId);
        }

        if (movedDuringDrag) {
            event.preventDefault();
            tableWrap.scrollLeft = startScrollLeft - distance;
        }
    });

    const stopPanning = () => {
        isDragging = false;
        tableWrap.classList.remove("is-panning");

        if (movedDuringDrag) {
            setTimeout(() => {
                movedDuringDrag = false;
            }, 0);
        }
    };

    tableWrap.addEventListener("pointerup", stopPanning);
    tableWrap.addEventListener("pointercancel", stopPanning);

    tableWrap.addEventListener("click", event => {
        if (!movedDuringDrag) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        movedDuringDrag = false;
    }, true);
}

function setupCalendarPanning() {
    const calendar = getElement("maintenance-calendar");

    if (!calendar || calendar.dataset.panReady === "true") {
        return;
    }

    calendar.dataset.panReady = "true";

    let startX = 0;
    let startScrollLeft = 0;
    let isDragging = false;
    let movedDuringDrag = false;

    calendar.addEventListener("pointerdown", event => {
        // Let mobile browsers handle touch swipes with native overflow scrolling.
        if (event.pointerType !== "mouse" || event.button !== 0 ||
            event.target.closest("button, a, input, select, textarea")) {
            return;
        }

        startX = event.clientX;
        startScrollLeft = calendar.scrollLeft;
        isDragging = true;
        movedDuringDrag = false;
        calendar.classList.add("is-panning");
    });

    calendar.addEventListener("pointermove", event => {
        if (!isDragging) {
            return;
        }

        const distance = event.clientX - startX;

        if (Math.abs(distance) > 5 && !movedDuringDrag) {
            movedDuringDrag = true;
            calendar.setPointerCapture?.(event.pointerId);
        }

        if (movedDuringDrag) {
            event.preventDefault();
            calendar.scrollLeft = startScrollLeft - distance;
        }
    });

    const stopPanning = event => {
        if (!isDragging) {
            return;
        }

        isDragging = false;
        calendar.classList.remove("is-panning");

        if (event?.pointerId !== undefined &&
            calendar.hasPointerCapture?.(event.pointerId)) {
            calendar.releasePointerCapture(event.pointerId);
        }
    };

    calendar.addEventListener("pointerup", stopPanning);
    calendar.addEventListener("pointercancel", stopPanning);
    calendar.addEventListener("lostpointercapture", stopPanning);

    calendar.addEventListener("click", event => {
        if (!movedDuringDrag) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        movedDuringDrag = false;
    }, true);
}

function renderCalendar() {
    const year = Number(getElement("calendar-year")?.value);
    const calendar = getElement("maintenance-calendar");

    if (!calendar || !Number.isInteger(year)) {
        return;
    }

    calendar.textContent = "";
    setupCalendarPanning();

    const firstDay = new Date(year, 0, 1);
    firstDay.setDate(firstDay.getDate() - ((firstDay.getDay() + 6) % 7));

    const now = new Date();

    for (let index = 0; index < 52; index++) {
        const startDate = new Date(firstDay);
        startDate.setDate(firstDay.getDate() + index * 7);

        const endDate = new Date(startDate);
        endDate.setDate(startDate.getDate() + 6);
        endDate.setHours(23, 59, 59, 999);

        const week = document.createElement("div");
        week.className = "week";

        if (startDate <= now && now <= endDate) {
            week.classList.add("current");
        }

        if (startDate > now) {
            week.classList.add("upcoming");
        }

        const tasks = cache.pms
            .filter(task => {
                const date = new Date(`${task.date}T00:00:00`);
                return date >= startDate && date <= endDate;
            })
            .map(task => `
                <div class="maintenance-dot ${
                    task.status === "Done"
                        ? "done"
                        : ["In Progress", "InProgress"].includes(task.status)
                            ? "in-progress"
                            : ""
                }">
                    <strong>${escapeHtml(task.asset)}</strong>
                    <br>
                    ${escapeHtml(task.type)}
                    <small>
                        ${escapeHtml(task.status)} · ${escapeHtml(task.date)}
                    </small>
                    <button class="btn-action"
                        data-edit-pms="${escapeHtml(task.id)}">
                        Edit
                    </button>
                    <button class="btn-action btn-danger"
                        data-delete-pms="${escapeHtml(task.id)}">
                        Delete
                    </button>
                </div>
            `)
            .join("");

        week.innerHTML = `
            <div class="week-number">Week ${index + 1}</div>
            <div class="week-date">
                ${startDate.toLocaleDateString()} –
                ${endDate.toLocaleDateString()}
            </div>
            ${tasks}
        `;

        calendar.appendChild(week);
    }

    calendar.querySelectorAll("[data-edit-pms]").forEach(button => {
        button.onclick = () => editPms(button.dataset.editPms);
    });

    calendar.querySelectorAll("[data-delete-pms]").forEach(button => {
        button.onclick = () => deletePms(button.dataset.deletePms);
    });
}

function editPms(id = "") {
    const task = cache.pms.find(item => item.id === id);

    getElement("pms-id").value = task?.id || "";
    getElement("pms-asset").value = task?.asset || "";
    getElement("pms-location").value = task?.location || "";
    getElement("pms-type").value = task?.type || "";
    getElement("pms-date").value = task?.date || "";
    getElement("pms-status").value = task?.status || "";

    openModal("pms-modal");
}

async function savePms(event) {
    event.preventDefault();

    const originalId = getElement("pms-id").value;
    const task = {
        id: originalId || createPmsId(),
        asset: getElement("pms-asset").value.trim(),
        location: getElement("pms-location").value.trim(),
        type: getElement("pms-type").value,
        date: getElement("pms-date").value,
        status: getElement("pms-status").value
    };

    if (await saveRecord("pms", task, originalId)) {
        getElement("calendar-year").value = task.date.slice(0, 4);
        closeModal("pms-modal");
        event.target.reset();
        await renderAll();
    }
}

async function deletePms(id) {
    const authorized = await requireAdminPassword("delete this PMS task");

    if (authorized && confirm("Delete this PMS task?")) {
        await deleteRecord("pms", id);
        await renderAll();
    }
}

function getUpcomingTasks() {
    const start = new Date();
    const end = new Date();

    start.setHours(0, 0, 0, 0);
    end.setDate(start.getDate() + 30);

    return cache.pms.filter(task => {
        const date = new Date(`${task.date}T00:00:00`);

        return (
            task.status !== "Done" &&
            date >= start &&
            date <= end
        );
    });
}

function showReminder() {
    const tasks = getUpcomingTasks();

    if (!tasks.length || getElement("reminder-modal")?.classList.contains("open")) {
        return;
    }

    getElement("reminder-list").innerHTML = tasks
        .map(task => `
            <div class="reminder-item">
                <strong>${escapeHtml(task.date)}</strong>
                <br>
                ${escapeHtml(task.asset)} — ${escapeHtml(task.type)}
                <br>
                ${escapeHtml(task.location)}
            </div>
        `)
        .join("");

    openModal("reminder-modal");
    playNotificationSound("reminder");
}

async function renderAll() {
    if (dataRenderPromise) {
        return dataRenderPromise;
    }

    dataRenderPromise = (async () => {
        await loadAllData();

        getElement("count-assets-metric")?.replaceChildren(
            document.createTextNode(String(cache.assets.length))
        );
        getElement("count-open")?.replaceChildren(
            document.createTextNode(String(cache.orders.filter(order =>
                order.status !== "Completed" && order.status !== "Cancelled"
            ).length))
        );
        getElement("count-completed")?.replaceChildren(
            document.createTextNode(String(cache.orders.filter(order =>
                order.status === "Completed"
            ).length))
        );
        getElement("count-upcoming-pms")?.replaceChildren(
            document.createTextNode(String(getUpcomingTasks().length))
        );

        renderOrders();
        renderAssets();
        renderSafetyEquipment();
        renderProjects();
        renderVendors();
        renderCalendar();
        updateNavigationNotifications();
    })();

    try {
        return await dataRenderPromise;
    } finally {
        dataRenderPromise = null;
    }
}

function excelCell(value) {
    return `<td>${escapeHtml(value)}</td>`;
}

function formatReportDate(value) {
    const date = String(value || "").slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return date;
    }

    const [year, month, day] = date.split("-");
    return `${Number(month)}/${Number(day)}/${year}`;
}

function getAssetReportRows() {
    return cache.assets.map(asset => ({
        id: asset.id || "",
        name: asset.name || "",
        location: asset.location || "",
        status: asset.status || "",
        remarks: asset.remarks || "",
        inspected: asset.inspected || ""
    }));
}

function getSafetyReportRows() {
    const monthNames = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
    ];

    return cache.safety.map(item => {
        const history = getSafetyInspectionHistory(item);
        const activities = Object.entries(history)
            .map(([month, activity]) => ({
                month,
                inspected: String(activity?.inspected || "").slice(0, 10),
                status: activity?.status || "",
                remarks: activity?.remarks || ""
            }))
            .filter(activity => activity.inspected);

        const legacyMonth = getInspectionMonthValue(item.inspection_month);
        if (item.inspected && !activities.some(activity =>
            activity.month === legacyMonth && activity.inspected === String(item.inspected).slice(0, 10)
        )) {
            activities.push({
                month: legacyMonth,
                inspected: String(item.inspected).slice(0, 10),
                status: item.status || "",
                remarks: item.remarks || ""
            });
        }

        const row = {
            "Equipment ID": item.id || "",
            "Type": item.type || "",
            "Name": item.name || "",
            "Location": item.location || ""
        };

        monthNames.forEach((monthName, index) => {
            const monthNumber = String(index + 1).padStart(2, "0");
            const monthActivities = activities
                .filter(activity => activity.month.slice(5, 7) === monthNumber)
                .sort((a, b) => a.inspected.localeCompare(b.inspected));
            const activity = monthActivities[monthActivities.length - 1] || {};

            row[monthName] = formatReportDate(activity.inspected);
        });

        const latest = activities.sort((a, b) =>
            a.inspected.localeCompare(b.inspected)
        )[activities.length - 1] || {};

        row["Current Status"] = latest.status || item.status || "";
        row.Remarks = latest.remarks || item.remarks || "";
        return row;
    });
}

function downloadReport(title, rows, fileName) {
    const excludedColumns = new Set(["user_id", "created_at", "updated_at"]);
    const columns = Object.keys(rows[0] || { Record: "" })
        .filter(column => !excludedColumns.has(column.toLowerCase()));
    const isSafetyReport = fileName === "safety-equipment";

    const header = isSafetyReport
        ? `<tr>
            <th colspan="4"></th>
            <th colspan="12">Inspection Month</th>
            <th colspan="2"></th>
        </tr>
        <tr>${columns.map(column =>
            `<th>${escapeHtml(column)}</th>`
        ).join("")}</tr>`
        : `<tr>${columns.map(column =>
            `<th>${escapeHtml(column)}</th>`
        ).join("")}</tr>`;

    const html = `
        <html>
            <head><meta charset="UTF-8"></head>
            <body>
                <h2>${escapeHtml(title)}</h2>
                <table border="1">
                    ${header}
                    ${rows.map(row => `
                        <tr>
                            ${columns.map(column =>
                                excelCell(row[column] ?? "")
                            ).join("")}
                        </tr>
                    `).join("")}
                </table>
            </body>
        </html>
    `;

    const blob = new Blob([html], {
        type: "application/vnd.ms-excel"
    });

    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${fileName}-${getToday()}.xls`;
    link.click();

    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function stopBarcodeScanner() {
    if (barcodeScanFrame) {
        cancelAnimationFrame(barcodeScanFrame);
        barcodeScanFrame = null;
    }

    barcodeStream?.getTracks().forEach(track => track.stop());
    barcodeStream = null;

    const video = getElement("barcode-video");

    if (video) {
        video.pause();
        video.srcObject = null;
    }
}

async function scanBarcodeFrame() {
    const video = getElement("barcode-video");

    if (!video || !barcodeDetector || !barcodeStream) {
        return;
    }

    try {
        const barcodes = await barcodeDetector.detect(video);
        const barcode = barcodes.find(item => item.rawValue);

        if (barcode) {
            const scannedTag = barcode.rawValue.trim();
            const records = cache[barcodeScanTarget] || [];
            const record = records.find(item =>
                String(item.id || "").trim().toLowerCase() === scannedTag.toLowerCase()
            );

            closeModal("barcode-scanner-modal");

            if (!record) {
                showNotification(`Barcode “${scannedTag}” was not found in the ${barcodeScanTarget === "safety" ? "safety equipment register" : "asset register"}.`);
                return;
            }

            if (barcodeScanTarget === "safety") {
                editSafetyEquipment(record.id);
            } else {
                editAsset(record.id);
            }
            showNotification(`Barcode “${scannedTag}” found.`);
            return;
        }
    } catch (error) {
        console.warn("Barcode scan failed:", error);
    }

    barcodeScanFrame = requestAnimationFrame(scanBarcodeFrame);
}

async function startBarcodeScanner(resetTarget = true) {
    if (resetTarget) {
        barcodeScanTarget = "assets";
    }
    const errorElement = getElement("barcode-scan-error");

    if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
        alert("Barcode scanning is not supported by this mobile browser. Enter the asset tag manually.");
        return;
    }

    try {
        barcodeDetector = new BarcodeDetector({
            formats: [
                "code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code"
            ]
        });
        barcodeStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false
        });

        const video = getElement("barcode-video");
        video.srcObject = barcodeStream;
        await video.play();
        errorElement.textContent = "";
        errorElement.style.display = "none";
        openModal("barcode-scanner-modal");
        barcodeScanFrame = requestAnimationFrame(scanBarcodeFrame);
    } catch (error) {
        stopBarcodeScanner();
        console.error("Unable to access barcode scanner:", error);
        errorElement.textContent = "Camera access was denied or unavailable. Allow camera access and try again, or enter the asset tag manually.";
        errorElement.style.display = "block";
        openModal("barcode-scanner-modal");
    }
}

function startSafetyBarcodeScanner() {
    barcodeScanTarget = "safety";
    startBarcodeScanner(false);
}

function setupEventHandlers() {
    if (eventHandlersRegistered) {
        return;
    }

        eventHandlersRegistered = true;
    setupBudgetTablePanning();
    setupSafetyTablePanning();


    getElement("login-form")?.addEventListener("submit", handleLogin);
    getElement("budget-table-body")?.addEventListener("change", saveBudgetValue);
    getElement("budget-table-body")?.addEventListener("click", deleteBudgetLineItem);
    getElement("budget-year-select")?.addEventListener("change", () => {
        setBudgetStatus(`Loading ${getSelectedBudgetYear()} budget…`);
        loadBudgetData();
    });
    getElement("add-budget-line-item-form")?.addEventListener("submit", addBudgetLineItem);
    getElement("download-budget-report")?.addEventListener("click", () => {
        const year = getSelectedBudgetYear();
                const rows = budgetData.map(item => ({
            "Budget Year": year,
            "Line Item": item.lineItem,
            "Expenditure Type": item.type,
            "Approved Budget": item.approved,
            ...Object.fromEntries(BUDGET_MONTHS.map(month => [month.label, item.monthly?.[month.field] || 0])),
            "Total Expenses": item.expenses,
            "Expenditure %": item.approved > 0 ? `${(item.expenses / item.approved * 100).toFixed(1)}%` : "—",
            "Savings / Remaining": item.approved - item.expenses
        }));
        downloadReport(`Budget and Expenditures ${year}`, rows, `budget-expenditures-${year}`);
    });
    renderBudget();
    getElement("toggle-login-password")?.addEventListener("click", () => {
        const password = getElement("login-password");
        const toggle = getElement("toggle-login-password");

        if (!password || !toggle) {
            return;
        }

        const isVisible = password.type === "text";
        password.type = isVisible ? "password" : "text";
        toggle.setAttribute("aria-pressed", String(!isVisible));
        toggle.setAttribute("aria-label", isVisible ? "Show password" : "Hide password");
    });
    getElement("facility-form")?.addEventListener("submit", addOrder);
    getElement("project-form")?.addEventListener("submit", saveProject);
    getElement("pms-form")?.addEventListener("submit", savePms);
    getElement("vendor-form")?.addEventListener("submit", saveVendor);
    getElement("asset-form")?.addEventListener("submit", saveAsset);
    getElement("safety-equipment-form")?.addEventListener("submit", saveSafetyEquipment);
    getElement("admin-password-form")?.addEventListener("submit", confirmAdminPassword);

    const reportedDate = getElement("date-reported");
    if (reportedDate && !reportedDate.value) {
        reportedDate.value = getToday();
    }

    getElement("add-project")?.addEventListener("click", () => editProject());
    getElement("add-pms")?.addEventListener("click", () => editPms());
    getElement("add-vendor")?.addEventListener("click", () => editVendor());
    getElement("btn-add-asset")?.addEventListener("click", () => editAsset());
    getElement("scan-asset-barcode")?.addEventListener("click", startBarcodeScanner);
    getElement("scan-safety-barcode")?.addEventListener("click", startSafetyBarcodeScanner);
    getElement("close-barcode-scanner")?.addEventListener(
        "click",
        () => closeModal("barcode-scanner-modal")
    );

    getElement("calendar-year")?.addEventListener("change", renderCalendar);
    getElement("asset-search")?.addEventListener("input", renderAssets);
    getElement("order-search")?.addEventListener("input", renderOrders);
    getElement("download-report")?.addEventListener("click", () => {
        downloadReport(
            "Facilities Management Report",
            [
                ...cache.orders,
                ...cache.assets,
                ...cache.pms,
                ...cache.projects,
                ...cache.vendors,
                ...cache.safety
            ],
            "facilities-report"
        );
    });

    getElement("add-safety-equipment")?.addEventListener("click", () => editSafetyEquipment());
    getElement("safety-equipment-month")?.addEventListener(
        "change",
        () => updateInspectionDateForSelectedMonth(false)
    );
    getElement("safety-equipment-search")?.addEventListener("input", renderSafetyEquipment);

    const reports = [
        ["download-pms-report", "PMS Calendar", "pms", "pms-calendar"],
        ["download-orders-report", "Work Orders", "orders", "work-orders"],
        ["download-projects-report", "Projects", "projects", "projects"],
        ["download-assets-report", "Assets", "assets", "assets"],
        ["download-safety-report", "Safety Equipment", "safety-report", "safety-equipment"],
        ["download-vendors-report", "Vendors", "vendors", "vendors"]
    ];

    reports.forEach(([buttonId, title, key, fileName]) => {
        getElement(buttonId)?.addEventListener(
            "click",
            () => downloadReport(
                title,
                key === "safety-report"
                    ? getSafetyReportRows()
                    : key === "assets"
                        ? getAssetReportRows()
                        : cache[key],
                fileName
            )
        );
    });

    getElement("logout-button")?.addEventListener("click", async () => {
        if (confirm("Are you sure you want to log out?")) {
            await logout();
        }
    });

    document.querySelectorAll("[data-close]").forEach(button => {
        button.onclick = () => closeModal(button.dataset.close);
    });
}

function applySafetyRealtimeChange(payload) {
    const record = payload?.new || payload?.old;
    const recordId = record?.id;

    if (!recordId) {
        return;
    }

    if (payload.eventType === "DELETE") {
        cache.safety = cache.safety.filter(item => item.id !== recordId);
    } else if (payload.eventType === "INSERT") {
        cache.safety = [
            record,
            ...cache.safety.filter(item => item.id !== recordId)
        ];
    } else {
        const index = cache.safety.findIndex(item => item.id === recordId);

        if (index >= 0) {
            cache.safety[index] = {
                ...cache.safety[index],
                ...record
            };
        } else {
            cache.safety.unshift(record);
        }
    }

    renderSafetyEquipment();
    updateNavigationNotifications();
}

function subscribeToChanges() {
    if (!supabaseClient?.channel || realtimeChannels.length) {
        return;
    }

    const refreshFromRealtime = payload => {
        // Safety rows are applied directly from the realtime payload. Do not
        // immediately call renderAll(), because a concurrent SELECT can return
        // the previous row and overwrite the freshly received status.
        if (payload?.table === TABLES.safety) {
            applySafetyRealtimeChange(payload);
            return;
        }

        clearTimeout(realtimeRefreshTimer);
        clearTimeout(realtimeRefreshTimer);
        realtimeRefreshTimer = setTimeout(async () => {
            if (realtimeRefreshInProgress) {
                return;
            }

            realtimeRefreshInProgress = true;

            try {
                await renderAll();
            } finally {
                realtimeRefreshInProgress = false;
            }
        }, 150);
    };

    Object.entries(TABLES).forEach(([key, table]) => {
        const channelName = `fms-${key}-changes`;
        const channel = supabaseClient
            .channel(channelName)
            .on(
                "postgres_changes",
                {
                    event: "*",
                    schema: "public",
                    table
                },
                refreshFromRealtime
            )
            .subscribe(async status => {
                if (status === "SUBSCRIBED") {
                    return;
                }

                if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                    console.warn(
                        `Realtime is unavailable for ${table}; automatic refresh will be used instead.`
                    );

                    const index = realtimeChannels.indexOf(channel);

                    if (index >= 0) {
                        realtimeChannels.splice(index, 1);
                    }

                    await supabaseClient.removeChannel(channel);
                }
            });

        realtimeChannels.push(channel);
    });

    clearInterval(realtimeFallbackTimer);
    realtimeFallbackTimer = setInterval(() => {
        if (!document.hidden && appInitialized && !realtimeRefreshInProgress) {
            renderAll();
        }
    }, 60000);

    // Safety inspections may also update localStorage when the optional
    // inspection_history column is unavailable, so refresh this table more
    // often than the general fallback interval.
    clearInterval(safetyFallbackTimer);
    safetyFallbackTimer = setInterval(() => {
        if (!document.hidden && appInitialized && !realtimeRefreshInProgress) {
            loadTable("safety").then(() => {
                renderSafetyEquipment();
                updateNavigationNotifications();
            });
        }
    }, 10000);
}

async function unsubscribeFromChanges() {
    clearTimeout(realtimeRefreshTimer);
    realtimeRefreshTimer = null;
    clearInterval(realtimeFallbackTimer);
    realtimeFallbackTimer = null;
    clearInterval(safetyFallbackTimer);
    safetyFallbackTimer = null;

    await Promise.all(
        realtimeChannels.map(channel => supabaseClient.removeChannel(channel))
    );

    realtimeChannels = [];
}

async function initializeData() {
    if (appInitialized) {
        return;
    }

    if (dataInitializationPromise) {
        return dataInitializationPromise;
    }

    dataInitializationPromise = (async () => {
        setupFacilitiesSubmenuViews();
        setupNavigation();
        createWorkOrderEditModal();
        setupEventHandlers();

        await initializeBudget();
        await renderAll();
        subscribeToChanges();
        showReminder();
        appInitialized = true;

        setTimeout(() => {
            const date = getElement("current-date");

            if (date) {
                date.textContent = new Date().toLocaleDateString("en-US", {
                    weekday: "long",
                    year: "numeric",
                    month: "long",
                    day: "numeric"
                });
            }
        }, 100);
    })();

    try {
        return await dataInitializationPromise;
    } finally {
        dataInitializationPromise = null;
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    setupEventHandlers();

    if (!supabaseClient?.auth) {
        const error = getElement("login-error");
        if (error) {
            error.textContent = "Login service is unavailable. Refresh the page and try again.";
            error.classList.add("visible");
        }
        return;
    }

    const { data: { session }, error: sessionError } =
        await supabaseClient.auth.getSession();

    if (sessionError) {
        console.error("Unable to restore the login session:", sessionError);
    }

    if (session) {
        sessionStorage.setItem("fms_logged_in", "true");
        sessionStorage.setItem("fms_current_user", session.user.email || "");
        sessionStorage.setItem("fms_current_role", "Administrator");
        showApplication(session.user);
        await startPresence(session.user);
        await initializeData();
    } else {
        document.querySelector(".sidebar")?.style.setProperty("display", "none");
        document.querySelector(".main-content")?.style.setProperty("display", "none");
    }

    if (!authStateListenerRegistered) {
        authStateListenerRegistered = true;
        supabaseClient.auth.onAuthStateChange(async (event, sessionState) => {
            if (event === "SIGNED_OUT" || !sessionState) {
                await unsubscribeFromChanges();
                await stopPresence();
                dataInitializationPromise = null;
                appInitialized = false;
                document.querySelector(".sidebar")?.style.setProperty("display", "none");
                document.querySelector(".main-content")?.style.setProperty("display", "none");
                getElement("login-screen")?.classList.remove("hidden");
                updateSignedInAccount(null);
                return;
            }

            if (event === "SIGNED_IN" && sessionState) {
                showApplication(sessionState.user);
                await startPresence(sessionState.user);
                await initializeData();
            }
        });
    }
});
