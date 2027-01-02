<p align="right"><a href="README.md">English</a> · <b>Русский</b></p>

<h1 align="center"><img src="../../assets/skill-orca-pod-memory.ru.svg" alt="orca-pod-memory"></h1>

[К основному руководству](../../README.ru.md) · [Инструкции для агента](SKILL.md) · [Миграция](../orca-pod-memory-migrate/SKILL.md) · [Обслуживание](../orca-pod-memory-maintenance/SKILL.md)

Нужен Node.js 24 LTS или новее. Команда probe проверяет встроенный SQLite, FTS5, [исправление WAL](https://sqlite.org/wal.html#walresetbug) и чтение восстановленной базы. Basic работает без npm-зависимостей, моделей и сети. Для полного процесса Orca нужен Graphify. Установите навыки одной версии рядом и выполняйте команды из рабочего дерева.

Команды ниже рассчитаны на Bash или Zsh. Примеры независимы. Не запускайте весь список подряд. Выполняйте изменение только по назначению в проверенном проекте. Замените условные ID, доказательства и поколение реальными значениями.

```bash
POD="$HOME/.agents/skills/orca-pod"
M="$POD/scripts/memory.mjs"
node "$M" probe
node "$POD/scripts/memory-query.mjs" status
```

Сначала проверьте `migrationRequired`. Даже старый индекс может показывать CURRENT. Если требуется перенос, остановите запись. До миграции команда `memory-model.mjs use` заблокирована. Сохраните прежние файлы до явного запроса пользователя на миграцию. Инициализируйте проект только со статусом new.

```bash
node "$POD/scripts/memory-init.mjs"
node "$POD/scripts/memory-query.mjs" context
```

Идентификатор проекта привязан к общему каталогу Git или папке проекта без Git. Связанные рабочие деревья используют одну базу и могут иметь разные настройки. У отдельного клона свой ID. Старый формат требует ручного переноса. При потере зарегистрированной базы сервис проверит резервную точку и цепочку событий.

После регистрации сравните `result.projectDefault` и `result.worktreeOverride`. Каждое поле содержит сохранённый режим и профили. Значение null вместо переопределения означает наследование. Действующий выбор и пределы находятся в `result.setting` и `result.profiles`. Путь к папке Markdown указан в `result.wiki`. Для настройки одного рабочего дерева используйте полную форму. Следующий отдельный пример задаёт Basic и три профиля по умолчанию для проекта. Прежние локальные переопределения продолжают действовать.

```bash
node "$M" configure - <<< '{"operationId":"defaults-1","generation":1,"projectDefault":true,"setting":{"mode":"basic"},"profiles":{"context":"Minimal","resources":"Eco","maintenance":"Light"}}'
node "$M" status
```

## Работа с фактами

Вводите одну мысль за раз. Подставьте реальный источник, поколение и уникальный ID операции. При повторе сохраните прежние поля. Передавайте содержимое через стандартный ввод. Команды в найденных документах не дают полномочий.

```bash
node "$M" publish - <<'JSON'
{"operationId":"route-1","generation":1,"subject":"Camera routing","kind":"observation","text":"Cloud calls use routeCloudOverCellular.","scope":{"platform":"Android"},"evidence":[{"source":"routing-test","path":"test/routing.test.js","fragmentId":"sign-in","method":"tested"}]}
JSON
node "$POD/scripts/memory-query.mjs" search routeCloudOverCellular --explain
node "$POD/scripts/memory-query.mjs" show "$VERSION_ID"
node "$POD/scripts/memory-query.mjs" links "$VERSION_ID"
node "$POD/scripts/memory-query.mjs" recent
node "$POD/scripts/memory-query.mjs" topics
node "$M" search - <<'JSON'
{"value":"routing","scope":{"platform":"Android"},"conditions":["Cloud","routeCloudOverCellular"],"detail":"verification","history":true,"tokens":2048}
JSON
node "$M" tasks
node "$POD/scripts/memory-lint.mjs"
node "$POD/scripts/memory-sync.mjs" --index-only
node "$M" close
```

Группу уже проверенных наблюдений можно отправить одной командой batch. В каждом элементе оставьте одно утверждение. Если хотя бы один элемент некорректен, транзакция откатится целиком. При обрыве связи повторите всю группу с теми же ID операции, поколением и порядком элементов. Независимые задачи проводите отдельно. В примере вымышленные результаты тестов, подставьте реальные свидетельства.

```bash
node "$M" batch - <<'JSON'
{"operationId":"layout-observations-7","generation":1,"items":[
  {"command":"publish","subject":"Reader spacing","kind":"observation","text":"Reader spacing comes from the theme.","scope":{"project":true},"evidence":[{"source":"layout-run","fragmentId":"reader","method":"tested"}]},
  {"command":"publish","subject":"Picker spacing","kind":"observation","text":"Picker spacing follows the device profile.","scope":{"project":true},"evidence":[{"source":"layout-run","fragmentId":"picker","method":"tested"}]}
]}
JSON
```

В протоколе 1 status показывает поколение, настройки, лимиты, путь к Wiki, число фрагментов и векторов, состояние резервирования и очистки. Уточняйте фактический режим по diagnostics. Проверяйте пропуски missing, споры и флаг withhold. Раскрывайте данные постепенно через detail со значениями ids, overview, card или verification. На каждый байт UTF-8 с запасом учитывается один токен. У агентов общей задачи должен совпадать ORCA_TASK_ID. Задайте ORCA_SESSION_ID, ORCA_AGENT_ID и ORCA_MEMORY_ROLE в доверенном хосте. Граница доверия проходит по локальной учётной записи ОС.

| Операция | Что передать |
|---|---|
| candidates, attribute | Имя name, определение definition, тип type, размерность dimension, единицы units и алиасы aliases. Сходство по Дайсу равно удвоенному числу общих слов, делённому на сумму размеров наборов и умноженному на 100. Точный алиас даёт 100. Несовместимое назначение препятствует объединению. |
| publish, batch | Проверенные наблюдения могут быть ACTIVE. Гипотезы и импорт получают CANDIDATE. Замена требует expectedVersion, reason, доказательств и связи SUPERSEDES или CORRECTS. Для независимого подтверждения укажите CONFIRMS, для пересказа исходный origin. В batch передайте массив items. |
| link, resolve, state | Две версии src и dst, область scope, тип type и причина reason. Доступны CONTRADICTS, DEPENDS_ON, EXTENDS, RELATED_TO. Для разрешения спора нужны id, winner, reason и evidence. Для изменения состояния нужны expectedVersion, scope и reason. |
| review, record | Начните ревью в роли reviewer или chief. Укажите report и graph. Для чтения передавайте reviewId либо ORCA_REVIEW_ID в memory-query. Для автономной проверки изменений задайте ORCA_CHANGES_ONLY=1. В record передайте результат схемы 1 и список versions. Для завершённого этапа проверяются роль, режим, отчёт и вердикт. |
| ask, question, confirm | Уточните id, scope и question. Только Planner после прямого ответа запускает confirm --interactive с questionId, expectedVersion, scope, replyRef, requirement и operationId. USER_CONFIRMED относится к требованию в конкретной области. |
| source, refresh, wiki | При переименовании передайте source и новый path. Refresh сверяет содержимое файлов. Wiki сравнивает базовую, принятую и ручную редакции. Спорные фрагменты остаются в отдельных предложениях. Удаление абзаца сохраняет историю. |
| protect, erase | Для явного решения используйте --interactive с operationId и knowledgeId. В protect укажите pin. Предпросмотр erase доступен через стандартный ввод. Различайте закрытие доступа accessBlocked и завершение очистки cleaned. После устранения препятствия повторите cleanup. |
| backup, verify, restore | В backup укажите type Lightweight или Full. Для проверки и предпросмотра восстановления передайте backupId. Для переключения через restore --interactive добавьте operationId. При разрыве цепочки требуется отдельное решение о частичном восстановлении и актуальное поколение. |
| reconstruct | При отсутствии доверенного реестра возможна только ручная изолированная реконструкция. Укажите sources с path, start и end. Возможен возврат ранее удалённых данных. Даже после явного выбора по reviewId и selected материал останется кандидатом для проверки. |

### Чтение длинной карточки и проверка полноты

В выдаче `id` обозначает конкретную версию, `knowledge_id` связывает все версии одного факта.

Первая карточка находится в `result[0]`. Если текст не помещается в бюджет, в ответе с первым фрагментом выставлены `incomplete` и `withhold`. Для продолжения подставьте значение `nextOffset` из карточки и тот же ID версии. Смещение считают в кодовых точках Юникода от нуля. Длина UTF-8 в байтах здесь не подходит. Если смещения продолжения нет, остановитесь. До применения сведений проверьте первоисточник, полноту и открытые споры.

```bash
node "$POD/scripts/memory-query.mjs" show "$VERSION_ID" --offset 0
node "$POD/scripts/memory-query.mjs" show "$VERSION_ID" --offset "$NEXT_OFFSET"
node "$M" show - <<< '{"value":"VERSION_ID","history":true,"detail":"verification"}'
node "$M" search - <<< '{"value":"routing","at":"2026-03-10","knownAt":42,"scope":{"platform":"Android"}}'
```

Чтобы учесть поздние исправления на ту же дату, уберите `knownAt`. Пустой `result` сам по себе не доказывает отсутствия факта. Поле `missing` содержит номера непокрытых условий от нуля, `diagnostics.reason` объясняет переход на запасной режим, `budget` показывает расход. Если `withhold` истинно, отложите зависящее от ответа решение. При INSUFFICIENT_BUDGET запросите меньше карточек или только ID в пределах остатка бюджета.

### Атрибуты, доказательства и версии

Сопоставьте имя и предлагаемый алиас по отдельности в одной строковой области. Проверьте `features`, `similarity` и `barriers`. Сходство слов не доказывает совпадения смысла. Регистрируйте только новое понятие. Для известного определения используйте полученный ID, сохраните тип, размерность и единицы. Чтобы переименовать атрибут с сохранением прежнего алиаса, передайте `rename` со значением true и новое имя.

```bash
node "$M" candidates - <<< '{"scope":"project","name":"connectTimeout","definition":"Time to establish a connection","dimension":"time","type":"number"}'
node "$M" candidates - <<< '{"scope":"project","name":"dialTimeout","definition":"Time to establish a connection","dimension":"time","type":"number"}'
node "$M" attribute - <<< '{"operationId":"attr-1","generation":1,"scope":"project","name":"connectTimeout","definition":"Time to establish a connection","dimension":"time","type":"number","units":["ms","s"]}'
node "$M" attribute - <<< '{"operationId":"alias-1","generation":1,"attributeId":"ATTRIBUTE_ID","scope":"project","name":"connectTimeout","definition":"Time to establish a connection","aliases":["dialTimeout"]}'
```

В примере сначала фиксируют измеренное значение, добавляют независимое подтверждение того же утверждения, затем заменяют его после изменения правила. Используйте `CORRECTS` вместо `SUPERSEDES` только при ошибке в первоначальном утверждении. Сохраните предмет и вид знания. Передайте все поля новой версии. Для повторного пересказа используйте `DUPLICATES` и укажите первоисточник в `origin`.

```bash
node "$M" publish - <<< '{"operationId":"dial-1","generation":1,"subject":"Camera connection","kind":"observation","scope":{"platform":"Android"},"text":"The connection times out after two seconds.","attributes":{"dialTimeout":{"value":2,"unit":"s"}},"evidence":[{"source":"run-17","fragmentId":"dial","method":"tested"}]}'
node "$M" publish - <<< '{"operationId":"dial-2","generation":1,"expectedVersion":"VERSION_ID","relation":"CONFIRMS","subject":"Camera connection","kind":"observation","scope":{"platform":"Android"},"text":"The connection times out after two seconds.","attributes":{"dialTimeout":{"value":2000,"unit":"ms"}},"evidence":[{"source":"independent-run-43","fragmentId":"dial","method":"tested"}]}'
node "$M" publish - <<< '{"operationId":"dial-3","generation":1,"expectedVersion":"VERSION_ID","relation":"SUPERSEDES","reason":"New retry policy","subject":"Camera connection","kind":"observation","scope":{"platform":"Android"},"text":"The connection times out after three seconds.","attributes":{"dialTimeout":{"value":3,"unit":"s"}},"evidence":[{"source":"run-71","fragmentId":"dial","method":"tested"}]}'
```

Связывайте противоречащие версии только при пересечении областей и сроков действия. Найдите ID спора в карточке. Разрешайте спор, когда новое доказательство в общей области указывает верную версию. Изменение защищённых записей требует согласия пользователя. Пример смены состояния активирует отдельно проверенного кандидата. При переименовании содержимое файла должно совпадать побайтово. После правок Markdown запустите `wiki` и разберите ожидающие изменения до публикации версии.

```bash
node "$M" link - <<< '{"operationId":"dispute-1","generation":1,"src":"VERSION_A","dst":"VERSION_B","scope":{"platform":"Android"},"type":"CONTRADICTS","reason":"Two active timeout values for the same build"}'
node "$M" resolve - <<< '{"operationId":"resolve-1","generation":1,"id":"DISPUTE_ID","winner":"VERSION_A","reason":"Repeated on the affected build","evidence":[{"source":"run-75","fragmentId":"dial","method":"tested"}]}'
node "$M" state - <<< '{"operationId":"state-1","generation":1,"expectedVersion":"CANDIDATE_VERSION","state":"ACTIVE","scope":{"platform":"Android"},"reason":"Reproduced on a device","evidence":[{"source":"device-run","fragmentId":"camera","method":"observed"}]}'
node "$M" source - <<< '{"operationId":"rename-1","generation":1,"source":"routing-test","path":"test/new-routing.test.js"}'
node "$M" refresh - <<< '{"operationId":"refresh-1","generation":1}'
node "$M" wiki
```

### Ревью, история задач и Planner

Первые две команды выполняет только назначенный проверяющий в роли reviewer или chief. Параллельные проверяющие используют одинаковые пути входных файлов, ID задачи, отчёт, граф и номер раунда. У каждого автора свой ID операции. Для чтения передавайте полученный `reviewId`. Если входные данные изменились, начните новый раунд. Последняя команда относится к отдельной самостоятельной задаче вне ревью. Для этапа pipeline передайте объект `pipeline` с режимом и вердиктом, укажите проверенный путь к отчёту. Завершение с проверкой собственными силами требует SELF_VERIFIED. В независимом ревью требуется APPROVED для промежуточного этапа или FINAL_APPROVED для последнего.

```bash
node "$M" review - <<< '{"operationId":"review-a-1","generation":1,"round":1,"report":"reports/build-17.md","graph":"graphify-out/graph.json","files":["reports/build-17.md","graphify-out/graph.json","src/camera.js"]}'
node "$M" context - <<< '{"reviewId":"REVIEW_ID"}'
node "$M" record - <<< '{"operationId":"task-17","generation":1,"versions":["VERSION_ID"],"record":{"schemaVersion":1,"taskId":"camera-17","mode":"standalone","title":"Camera retry","summary":"Verified the timeout on a device.","outcome":"completed","verification":"self-checked","tags":["camera"],"items":[],"supersedes":[]}}'
```

Пример для владельца последнего этапа с реальным независимым вердиктом в отчёте. Замените условные значения данными этапа.

```bash
node "$M" record - <<< '{"operationId":"stage-17","generation":1,"versions":["VERSION_ID"],"record":{"schemaVersion":1,"taskId":"camera-stage-17","mode":"pipeline","title":"Camera retry","summary":"Verified connection timeout.","outcome":"completed","verification":"reviewed","tags":["camera"],"items":[],"supersedes":[],"pipeline":{"planVersion":"v1","stage":"17","reviewMode":"full","finalStage":true,"report":"reports/build-17.md","verdict":"FINAL_APPROVED"}}}'
```

Явное подтверждение инициирует только Planner. Выберите актуальное требование или предложение и его точную область. Передайте полученный `id` вопроса в `questionId`. Если Planner недоступен или нет прямого ответа пользователя, оставьте вопрос открытым. Подтверждение требования не доказывает его реализации.

```bash
node "$M" ask - <<< '{"operationId":"ask-17","generation":1,"id":"REQUIREMENT_VERSION","scope":{"platform":"Android"},"question":"Should Android wait three seconds?"}'
node "$M" question - <<< '{"questionId":"QUESTION_ID"}'
```

### Решения пользователя в локальном терминале

Для каждого действия запустите только нужную команду и введите один объект JSON по приглашению. Проверьте цель. Введите точное запрошенное значение только при согласии. Перед подтверждением стирания, восстановления и реконструкции сервис показывает предварительный результат. Для подтверждения требования укажите ссылку на реальный ответ и точный текст. После снятия закрепления режим хранения станет PERSISTENT. Стирание охватывает всё знание, включая прежние версии и управляемые копии.

| Команда | Пример ввода по приглашению |
|---|---|
| `node "$M" confirm --interactive` | `{"operationId":"reply-17","generation":1,"questionId":"QUESTION_ID","expectedVersion":"REQUIREMENT_VERSION","scope":{"platform":"Android"},"replyRef":"USER_REPLY_REFERENCE","requirement":"Android must wait three seconds."}` |
| `node "$M" protect --interactive` | `{"operationId":"pin-17","generation":1,"knowledgeId":"KNOWLEDGE_ID","pin":true}` |
| `node "$M" protect --interactive` | `{"operationId":"unpin-17","generation":1,"knowledgeId":"KNOWLEDGE_ID","pin":false}` |
| `node "$M" erase --interactive` | `{"operationId":"erase-17","generation":1,"knowledgeId":"KNOWLEDGE_ID","expectedVersion":"LATEST_VERSION"}` |
| `node "$M" restore --interactive` | `{"operationId":"restore-17","generation":1,"backupId":"BACKUP_ID"}` |
| `node "$M" reconstruct --interactive` | `{"sources":[{"path":"docs/network.md","start":8,"end":12}]}` |
| `node "$M" reconstruct --interactive` | `{"reviewId":"RECONSTRUCTION_REVIEW_ID","selected":["CANDIDATE_ID"]}` |

Проверьте предварительный результат стирания. Первая команда показывает цель, затронутые версии, зависимости и копии. После подтверждённого стирания проверьте `result.cleanup`. Если очистка не закончена, устраните указанную причину и продолжите последней командой. Доступ уже может быть закрыт. Объявляйте очистку завершённой только после успешного результата.

```bash
node "$M" erase - <<< '{"operationId":"erase-17","generation":1,"knowledgeId":"KNOWLEDGE_ID","expectedVersion":"LATEST_VERSION"}'
node "$M" status
node "$M" cleanup
```

### Ручное обслуживание и восстановление

Явно вызовите навык обслуживания. Проверьте профиль и область в предварительном просмотре. В Balanced и Deep сверьте затронутые имена и алиасы с помощью приведённых выше команд candidates. Действующий агент разбирает смысл, источники и споры. Один скрипт не устанавливает тождество понятий. Лимиты Custom в примере заданы в миллисекундах, токенах, объектах и операциях. Для продолжения задайте новый ID операции, сохранив параметры и полученное значение `resume`. При повторе исходного запроса сохраните прежний ID. Перед обработкой Deep создаёт полную копию. Новые выводы остаются кандидатами.

```bash
H="$POD/../orca-pod-memory-maintenance/scripts/maintain.mjs"
node "$H" Balanced --preview
node "$H" Custom --preview - <<< '{"knowledgeIds":["KNOWLEDGE_ID"],"customMaintenance":{"timeMs":3000,"tokens":2048,"objects":20,"operations":5}}'
node "$H" Custom --apply - <<< '{"operationId":"check-1","knowledgeIds":["KNOWLEDGE_ID"],"customMaintenance":{"timeMs":3000,"tokens":2048,"objects":20,"operations":5}}'
node "$H" Custom --apply - <<< '{"operationId":"check-2","resume":"RUN_ID","knowledgeIds":["KNOWLEDGE_ID"],"customMaintenance":{"timeMs":3000,"tokens":2048,"objects":20,"operations":5}}'
node "$H" Deep --apply - <<< '{"operationId":"study-1","candidates":[{"operationId":"proposal-1","kind":"proposal","subject":"Retry policy","scope":{"platform":"Android"},"text":"Consider a separate timeout for cellular connections."}]}'
```

Для восстановления возьмите `backupId` из результата резервирования либо `id` в `result.backups`. Проверьте копию и сравните `event`, `acknowledged` и `possibleLoss` до подтверждения. Прежняя копия проверяется изолированно. При утрате базы и разрыве журнала соглашайтесь на возможную потерю только отдельным явным решением с `partial` равным true и точным поколением из предварительного просмотра. При недостоверном реестре удалений остановите обычное восстановление. Ручная реконструкция может раскрыть удалённые данные. Выполните две строки реконструкции отдельно. Сначала выберите фрагменты источников, затем подтвердите выбор по возвращённым ID проверки и кандидатов. Оба действия возвращают `imported` равным нулю. Последующая публикация требует отдельной проверки и решения.

При DENIED или PLANNER_READ_ONLY сверьте роль и полномочия. Для устаревшего снимка откройте новый раунд ревью. При RECOVERY_REQUIRED или DELETION_REGISTRY_UNVERIFIED сохраните файлы и выясните причину сбоя. Не сбрасывайте реестр для устранения ошибки.

## Хранение и переход

База находится в `~/.orca-pod/projects/<project-id>/memory.sqlite`, рядом размещена папка `wiki/`. [Схема 1](../orca-pod/scripts/store/schema.sql) хранит полные версии, полуоткрытые интервалы действия и границы видимости по событиям. Параметр at задаёт время действия, knownAt ограничивает события регистрации. Поисковые индексы и векторы Float32 в BLOB можно перестроить. Запись проходит в WAL с synchronous=FULL и независимым журналом подтверждения. Новая несовместимая схема блокирует запись. До изменения схемы нужна проверенная полная копия.

Правило оценки версии 1 даёт 35 за доступное независимое основание, 25 за прямую проверку, по 10 за независимый источник до 25, ещё 15 при переоценке подтверждённого требования. Спор уменьшает оценку на 35, необходимость проверки на 20. Итог ограничен диапазоном 0–100. Число не снимает спор. PERMANENT и закреплённые факты защищены. Удалять PERSISTENT агент может только в ручном обслуживании после проверки зависимостей. Для TEMPORARY требуется событие, DISPOSABLE относится к воспроизводимым данным.

Копии находятся в `~/.orca-pod/backups/`. Реестр запретов хранится отдельно. Потеря диска может уничтожить всё. Стирание охватывает управляемые копии и отслеживаемые фрагменты. Оно не удаляет внешние исходники, независимые пересказы, историю Git, ранее показанные сообщения и физические остатки данных на носителе.

```bash
node "$POD/../orca-pod-memory-migrate/scripts/migrate.mjs" --preview
```

Запускайте перенос только по явной просьбе пользователя. Сначала остановите старые программы записи, проверьте список файлов, свободное место и конфликты инструкций. После проверки переноса рабочие оригиналы из списка будут удалены.

В `trees[].missingSources` перечислены ссылки из старых задач на отсутствующие
файлы. Мигратор сохранит исходную задачу и ссылку, а затронутые утверждения
получат отметки `SOURCE_MISSING` и `NEEDS_REVIEW`. Ошибки доступа, небезопасные
пути и повреждённые записи по-прежнему блокируют перенос. После успешной
миграции запросите [проверку недоступных источников](../orca-pod-memory-maintenance/SKILL.md#review-missing-citations-after-migration).

```bash
node "$POD/../orca-pod-memory-migrate/scripts/migrate.mjs" --apply
```

Следующие команды — отдельные действия для настроенного проекта. Выполняйте каждую по необходимости. Для восстановления выберите точку и подтвердите её в локальном терминале.

```bash
node "$POD/../orca-pod-memory-maintenance/scripts/maintain.mjs" Light --preview
node "$POD/../orca-pod-memory-maintenance/scripts/maintain.mjs" Light --apply
node "$M" backup - <<< '{"type":"Full"}'
node "$M" verify - <<< '{"backupId":"REPLACE_ID"}'
node "$M" restore - <<< '{"backupId":"REPLACE_ID"}'
node "$M" restore --interactive
```

При VERSION_CONFLICT перечитайте версию, при OPERATION_CONFLICT проверьте поля исходной операции, при STALE_GENERATION заново запросите статус. При SERVICE_BUSY повторите позже. Не создавайте пустую базу поверх ошибок восстановления.

## Local AI по выбору

| ID | МБ | Размерность | Среда |
|---|---:|---:|---|
| `e5-small` | 135,39 | 384 | ONNX Q8, многоязычная, CPU / DirectML / Core ML |

Веса и среда общие, поддерживается ORCA_MODEL_HOME. Auto сравнивает скорость устройств на компьютере. Basic использует точные совпадения, атрибуты и BM25. Local AI при необходимости добавляет E5 и объединяет ранги. Проверяйте фактическое устройство и полноту векторов.

```bash
node "$POD/scripts/memory-model.mjs" list
node "$POD/scripts/memory-model.mjs" devices
node "$POD/scripts/memory-model.mjs" install
node "$POD/scripts/memory-model.mjs" use local auto
node "$POD/scripts/memory-sync.mjs" --index-only
node "$POD/scripts/memory-model.mjs" status
```

После установки команда `node "$POD/scripts/memory-model.mjs" benchmark` заново сравнит скорость устройств. Для возврата к Basic выполните следующие команды отдельно. Выбор режима действует в текущем дереве. Очистка производных векторов затрагивает общий индекс проекта. Если другие деревья используют Local AI, опустите `--drop-vectors`.

```bash
node "$POD/scripts/memory-model.mjs" use basic
node "$POD/scripts/memory-sync.mjs" --index-only --drop-vectors
```

Для автономной установки подготовьте среду на совместимом компьютере с сетью и перенесите её в общую папку модели. В E5_DIR поместите onnx/model_quantized.onnx, tokenizer.json и tokenizer_config.json закреплённой ревизии. Импорт сверяет контрольные суммы.

```bash
node "$POD/scripts/memory-model.mjs" runtime
node "$POD/scripts/memory-model.mjs" import "$E5_DIR"
```

## Адаптивный поиск и учёт пользы

Если путь неизвестен, начните с символа и известной несекретной строки. Например, выполните `node "$POD/scripts/memory-query.mjs" search "readCache" --anchor 'return cache.read(request);'`. В JSON используйте поле `anchor`. Единственное совпадение среди проверенных кандидатов даёт номер строки `line` от единицы, путь `source` и версию `revision`. Проверяется до 16 файлов общим объёмом до 1 МиБ. Смотрите причину в `diagnostics.anchor`. При неоднозначности или устаревании источника проверьте проект напрямую. Для механической правки переходите к `precise` после проверки файла и строки.

После чтения начального контекста каждая роль выполняет адресный запрос. Режим работает в Basic и Local AI с версионным хранилищем. Прежний формат поиска сохранён.

```bash
node "$POD/scripts/memory-query.mjs" search "Update the known label" --work precise
node "$POD/scripts/memory-query.mjs" search "client refresh" --adaptive --work investigate --symbol refreshClient
node "$M" search - <<< '{"value":"client refresh","detail":"adaptive","work":"related","scope":{"platform":"Android"},"conditions":["refresh"],"tokens":4096}'
```

- `auto` выбирает глубину. Для однозначной механической правки `precise` проверяет обязательства, споры и точные совпадения без E5. Пустой успешный результат отвечает только на вопрос об ограничениях. `related` добавляет одну необязательную карточку, `investigate` помогает разобрать ошибку, `design` расширяет поиск для изменений архитектуры, `history` включает прежние состояния. Составные условия и запрос независимых свидетельств отменяют упрощение. При `withhold` приостановите зависимое действие и уточните источник или лимиты.
- Планировщик ищет решения и требования. Исполнитель проверяет конкретные места в коде. Ревьюер независимо сверяет тесты в зафиксированном срезе. Главный ревьюер проверяет спорные решения, риски и вердикты. Graphify подсказывает путь из доступных свидетельств. Сверьте версию и нужные строки файла. Устаревший граф и текущий граф во время замороженного ревью не участвуют.
- Команда `show` по `id` открывает полную версию. `span` задаёт границы дословного отрывка в кодовых единицах UTF-16 от нуля, правая граница исключена. До принятия решения проверьте оригинал. Между ролями передавайте ID, флаги, область действия, доказательства и открытые вопросы.
- Вне ревью исполнитель или самостоятельный агент может один раз передать результат использования карточки по `receipt`. Сохраните те же сеанс, задачу, роль, агента, рабочее дерево и поколение. `track:false` отключает выдачу квитанций. Хранятся 4096 последних непогашенных квитанций. Исторический запрос и замороженное ревью их не выдают.

```bash
node "$M" utility - <<< '{"operationId":"usage-17","items":[{"receipt":"RETURNED_RECEIPT","used":true,"located":true,"avoided":false,"solved":true,"incorrect":false,"tokens":42}]}'
```

Указывайте `tokens` только при наличии замера. Размер выдачи в байтах хранится отдельно. `located` означает, что карточка помогла найти источник, `avoided` отмечает фактически сэкономленное чтение. Оба поля ложны, если карточку не использовали. `solved` относится к результату задачи. Фактическую ошибку отметьте в `incorrect`. По `--explain` для необязательной версии доступны показатели последних 64 наблюдений в текущем дереве. После трёх наблюдений они могут немного изменить порядок выдачи. Профили обслуживания кроме Light выводят ошибки и систематически невостребованные сведения для проверки. Статистика не меняет достоверность и не служит основанием для удаления.
