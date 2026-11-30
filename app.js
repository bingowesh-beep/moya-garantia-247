
const app = document.getElementById("app");
const API = window.APP_CONFIG.API_URL;
const tg = window.Telegram?.WebApp;

tg?.ready();
tg?.expand();

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  })[c]);
}

function money(v) {
  return Number(v || 0).toLocaleString("ru-RU") + " сум";
}

async function request(action, fields = {}) {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      initData: tg?.initData || "",
      ...fields
    })
  });
  const d = await r.json();
  if (!r.ok || !d.ok) throw new Error(d.error || "Ошибка сервера");
  return d;
}

function errorBox(e) {
  alert(e.message || "Произошла ошибка");
}

async function start() {
  try {
    if (!tg?.initData) {
      app.innerHTML = "<h2>Моя Гарантия 24/7</h2><p>Откройте приложение через Telegram.</p>";
      return;
    }

    const d = await request("me");

    if (d.role === "admin") return await adminPage();
if (d.role === "client") return await clientPage();

    app.innerHTML = `
      <h2>Моя Гарантия 24/7</h2>
      <p>${esc(d.message)}</p>
      <p>Свяжитесь с мастером для привязки вашего Telegram.</p>`;
  } catch (e) {
    app.innerHTML = `
      <h2>Моя Гарантия 24/7</h2>
      <p>Ошибка: ${esc(e.message)}</p>
      <button onclick="location.reload()">Повторить</button>`;
  }
}

async function adminPage() {
  const d = await request("admin_dashboard");

  app.innerHTML = `
    <h2>Моя Гарантия 24/7</h2>
    <h3>Панель администратора</h3>

    <section class="panel">
      <h3>Добавить клиента</h3>
      <form id="clientForm">
        <input name="full_name" placeholder="Ф.И.О. клиента" required>
        <input name="phone" placeholder="Телефон" required>
        <input name="telegram_id" placeholder="Telegram ID клиента">
        <button>Сохранить клиента</button>
      </form>
    </section>

    <section class="panel">
      <h3>Добавить работу</h3>
      <form id="jobForm">
        <select name="client_id" required>
          <option value="">Выберите клиента</option>
          ${(d.clients || []).map(c => `
            <option value="${c.id}">${esc(c.full_name)} — ${esc(c.phone)}</option>
          `).join("")}
        </select>

        <input name="job_title" placeholder="Название работы" required>
        <textarea name="description" placeholder="Описание работы"></textarea>

        <label>Дата начала работы</label>
        <input type="date" name="start_date" required
          value="${new Date().toISOString().slice(0,10)}">

        <input type="number" name="labor_cost" placeholder="Стоимость работы" min="0" value="0">
        <input type="number" name="materials_cost" placeholder="Стоимость материалов" min="0" value="0">

        <label>Гарантия в месяцах</label>
        <input type="number" name="warranty_months" min="0" max="120" value="12" required>

        <label>Материалы: название; количество; цена</label>
        <textarea name="materials" placeholder="Кабель; 10; 5000&#10;Розетка; 2; 25000"></textarea>

        <label>
          <input type="checkbox" name="third_party_interference">
          Вмешательство третьих лиц
        </label>

        <textarea name="third_party_notes" placeholder="Описание вмешательства"></textarea>
        <button>Создать гарантийную запись</button>
      </form>
    </section>

    <section class="panel">
      <h3>Клиенты (${(d.clients || []).length})</h3>
      ${(d.clients || []).map(c => `
        <p><b>${esc(c.full_name)}</b><br>
        Телефон: ${esc(c.phone)}<br>
        Telegram ID: ${esc(c.telegram_id || "Не привязан")}</p><hr>
      `).join("") || "Клиентов пока нет"}
    </section>

    <section class="panel">
      <h3>Гарантийные записи (${(d.jobs || []).length})</h3>
      ${(d.jobs || []).map(j => `
        <p><b>${esc(j.job_title)}</b><br>
        Клиент: ${esc(j.clients?.full_name || "")}<br>
        Начало: ${esc(j.start_date)}<br>
        Окончание гарантии: ${esc(j.warranty_end)}<br>
        Стоимость работы: ${money(j.labor_cost)}<br>
        Стоимость материалов: ${money(j.materials_cost)}<br>
        ${j.third_party_interference
          ? "<b>Есть отметка о вмешательстве третьих лиц. Требуется проверка администратора.</b>"
          : ""}
        </p><hr>
      `).join("") || "Записей пока нет"}
    </section>
  `;

  document.getElementById("clientForm").onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await request("admin_create_client", {
        full_name: f.get("full_name"),
        phone: f.get("phone"),
        telegram_id: f.get("telegram_id")
      });
      alert("Клиент добавлен");
      await adminPage();
    } catch (err) {
      errorBox(err);
    }
  };

  document.getElementById("jobForm").onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);

    try {
      const materials = String(f.get("materials") || "")
        .split("\n")
        .filter(x => x.trim())
        .map(line => {
          const p = line.split(";").map(x => x.trim());
          return {
            material_name: p[0],
            quantity: Number(p[1] || 1),
            price: Number(p[2] || 0)
          };
        });

      await request("admin_create_job", {
        client_id: Number(f.get("client_id")),
        job_title: f.get("job_title"),
        description: f.get("description"),
        start_date: f.get("start_date"),
        labor_cost: Number(f.get("labor_cost")),
        materials_cost: Number(f.get("materials_cost")),
        warranty_months: Number(f.get("warranty_months")),
        materials,
        third_party_interference: f.has("third_party_interference"),
        third_party_notes: f.get("third_party_notes")
      });

      alert("Гарантийная запись создана");
      await adminPage();
    } catch (err) {
      errorBox(err);
    }
  };
}

async function clientPage() {
  const d = await request("client_jobs");

  app.innerHTML = `
    <h2>Моя Гарантия 24/7</h2>
    <h3>Здравствуйте, ${esc(d.client.full_name)}</h3>
    <p>Ваши гарантийные записи:</p>

    ${(d.jobs || []).map(j => `
      <section class="panel">
        <h3>${esc(j.job_title)}</h3>
        <p>${esc(j.description || "")}</p>
        <p>Дата начала: ${esc(j.start_date)}</p>
        <p>Срок гарантии: ${esc(j.warranty_months)} месяцев</p>
        <p>Гарантия до: <b>${esc(j.warranty_end)}</b></p>
        <p>Стоимость работы: ${money(j.labor_cost)}</p>
        <p>Материалы: ${money(j.materials_cost)}</p>

        <h4>Материалы</h4>
        ${(j.materials || []).map(m => `
          <p>${esc(m.material_name)} — ${esc(m.quantity)} шт. — ${money(m.price)}</p>
        `).join("") || "<p>Нет данных</p>"}

        <h4>История обслуживания</h4>
        ${(j.warranty_history || []).map(h => `
          <p>${esc(h.event_description)} — ${esc(h.created_at)}</p>
        `).join("") || "<p>История пока пуста</p>"}

        ${j.third_party_interference
          ? "<p><b>Есть отметка о вмешательстве третьих лиц. Обратитесь к мастеру для проверки.</b></p>"
          : ""}
      </section>
    `).join("") || "<p>Гарантийных записей пока нет.</p>"}
  `;
}

start();
      
