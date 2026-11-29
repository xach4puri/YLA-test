# ოლიმპიადის რეგისტრაციის, პროფილისა და მონაწილეთა ცხრილის მოდული

Модуль сайта олимпиады на грузинском языке:
- Главная страница с информацией об олимпиаде и кнопкой регистрации (в шапке и после инфо-блока).
- Регистрация и вход с автоматическим переходом в профиль участника.
- Автоматическое закрытие регистрации по дедлайну, лимиту мест или вручную.
- Закрытая таблица участников только для администраторов и организаторов (поиск, фильтры, смена статуса, заметки, добавление/удаление, CSV-экспорт).

## Локальный запуск

```bash
npm start
```

Сайт откроется на `http://localhost:3000`.

## Как залить в Git и развернуть на Render

### 1. Публикация в GitHub

```bash
git init
git add .
git commit -m "Initial commit: olympiad registration module"
git branch -M main
git remote add origin https://github.com/<ТВОЙ_ЛОГИН>/<ТВОЙ_РЕПОЗИТОРИЙ>.git
git push -u origin main
```

### 2. Деплой на Render

**Вариант A — через Blueprint (`render.yaml`):**
1. Зайди на [render.com](https://render.com) → **New +** → **Blueprint**.
2. Подключи свой GitHub-репозиторий — Render автоматически прочитает `render.yaml` и запустит деплой.

**Вариант B — вручную (Web Service):**
1. Зайди на [render.com](https://render.com) → **New +** → **Web Service**.
2. Выбери репозиторий и укажи настройки:
   - **Runtime:** `Node`
   - **Build Command:** `npm test` (или оставь пустым)
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz`

> **Примечание про бесплатный тариф Render:** на тарифе `Free` файловая система сбрасывается после засыпания или нового деплоя, поэтому `data/db.json` вернётся к начальным демо-данным. На платном тарифе можно подключить **Persistent Disk** (например, в `/var/data`) и добавить переменную окружения `DB_PATH=/var/data/db.json`.

## Демо-аккаунты (для проверки)

- **Админ:** `admin@olympiad.ge` / `admin123`
- **Организатор:** `organizer@olympiad.ge` / `org123`
- **Участник:** `luka.maisuradze@example.ge` / `student123`
