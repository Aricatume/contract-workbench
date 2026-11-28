# Изолированный кандидат разбора договора

Работа находится только в ветке `work/contract-review`. `core/contract-review.js` — побайтовая копия исходного `contract-workbench/server/contract-review.js`, SHA-256 `6b329c76028740a6c059abc4ae747924f5bebe329ad39a24421cb601a0368dc8`. Порт сохраняет однопроходный prompt, валидатор и форму результата. `src/review-core.js` — отдельный браузерный вход; он не импортируется `app.js` или действующим engine. Задача `risks` не заменена. Из этого переноса не следует смысловая готовность модели.

```js
import {
  preflightContractReview, runContractReview,
  validateContractReview, renderContractReview,
  planContractReview, validateReviewIndex,
  reviewPairSchedule, materializeReviewPair, planReviewEvidenceBundle,
  validateReviewCandidates, prepareCandidateEvidence,
  validateReviewEvidence, renderReviewEvidence
} from './src/review-core.js';
```

Однопроходный интерфейс прежний:

```js
preflightContractReview({document, request, options: {thinking: false}})
runContractReview({job, document, request, options: {thinking: false},
  signal, onProgress, completeFn})
// -> {result, coverage, warnings, diagnostics}
```

`request.partyRole` — `buyer|seller`, `instructions` — до 6000 символов. Считаются фактические байты UTF-8 сериализованного массива messages, включая system/schema. Лимит 24 000 не увеличен. Один вызов с `responseFormat: 'json'`, `maxTokens: 6000`; reasoning по умолчанию false. Ошибки JSON, цитат, транспорта и `outputComplete:false` не исправляются скрытыми повторами. Схема различает условие договора, условный риск, предполагаемый внутренний конфликт и вопрос. Совпадение цитат не доказывает толкование. `semanticCompletenessEstablished` всегда false.

Все 13 исходных проверок перенесены и проходят на собранном браузерном ESM-модуле с теми же crypto/transport aliases и Buffer shim. Их смысл — технические границы, не проверка суждений живой модели. Отдельные смысловые опыты корневого агента учитываются самостоятельными артефактами; здесь они не объявляются пройденными.

## Фактический контроль модели — 28 ноября 2026

Кандидат **не принят для замены рабочего разбора рисков**. На неизменном однопроходном SHA, указанном выше, проведены ограниченные локальные проверки:

- S01, `qwen3.5:9b`, `thinking:false`: один ответ прошёл проверку структуры и точных цитат, распознал противоречие частичной поставки, но выдумал необратимость аванса. Ни условие об авансе, ни сценарий просрочки не исключают последующую поставку или возврат. Это существенная смысловая ошибка.
- S04, `qwen3.5:9b`, `thinking:false`: один запрос завершился таймаутом 300048 мс без сохранённого итогового ответа. Различение общего правила и явного исключения не оценено.
- S01, `qwen3.5:9b`, `thinking:true`: в фактическом запросе изменился только `think`; один запрос завершился таймаутом 300020 мс без сохранённого итогового ответа. Смысл не оценён. Seed не задан; из этого ограниченного опыта не следует общий причинный вывод о качестве режима.
- S01, `qwen3:14b`, `thinking:false`, `stream:false`: один POST завершился таймаутом **300036 мс**, сохранённых responses нет. Итогового текста для смысловой оценки не получено. Источник: `output/review-pilot/2026-11-28T14-48-24.694Z/01.json`.
- S04, `qwen3.5:9b`, `thinking:false`, `stream:true`: повторён сохранённый запрос с единственным изменением body `stream:false` → `true`; prompt, `num_ctx:32768`, `num_predict:6000` и предел 300 с прежние. Один POST завершился за **153731 мс**, HTTP 200, `done:true`, `done_reason:stop`. Первые данные content пришли через 9635 мс; получено 1899 content chunks, 0 отдельных thinking chunks и 1929 eval tokens. Chunk и token — разные измерения. Итоговый JSON отклонён валидатором с **`structural_failure` / `REVIEW_SCHEMA`**; смысл не оценён.

В потоковом S04 object с ключами findings/outputComplete впервые разобрался через 153596 мс; done пришёл через 126 мс после этого, новых content deltas не было. В этом прогоне не наблюдался длинный хвост «готовый JSON → бесконечные пробелы». Более быстрое завершение одного потокового запуска не устанавливает причину прежних таймаутов и не подтверждает streaming как исправление: seed не зафиксирован, новая генерация и условия выполнения могли отличаться. Пустой responses[] прежнего runner не доказывает отсутствия внутренней генерации — response сохранялся только после чтения всего тела.

Точная ветка отказа потокового S04 неизвестна: диагностический runner заменил исходное сообщение валидатора общим текстом и не записал отвергнутый final JSON. SHA, размеры и счётчики не позволяют восстановить ответ или ошибочное поле. Это диагностический пробел runner, а не доказательство конкретного дефекта схемы или цитаты. Принятого разбора нет. Артефакты: `output/review-pilot/stream-diagnostic/run-2026-11-28T14-58-41.446Z/`; фактологический readback — `output/review-pilot/stream-diagnostic/inspection.json`.

Для будущего опыта подготовлен отдельный ignored `run-s04-v2.mjs`: он сохраняет исходные validator code/message и безопасный структурный path, если тот предоставлен, а final JSON при schema failure — как `final-content-untrusted.json`, без признания валидным разбором. Отдельный API thinking channel не сохраняется; обработка final channel явно отмечает удаление tagged thinking и trim. Выполнены только offline prepare, syntax и **3 controlled persistence tests**; модель и локальные API эта подготовка не вызывала. V2 реально не запускался. Исторические result/request/delta artifacts, основные candidate/transport/manifest не изменены; сырые `output/` файлы не входят в git. Длинный маршрут этим опытом не исполнялся.

Автоматических повторов и исправления ответов не было. Исходные запросы/ответы и проверки сохранены локально в `output/review-pilot/2026-11-28T14-24-40.733Z`, `output/review-pilot/2026-11-28T14-33-32.833Z` и `output/acceptance-review/*independent-review*`. Эти артефакты не входят в публичную сборку. Техническая готовность планировщика и адаптера не отменяет выявленную смысловую ошибку; исполнитель длинного маршрута и замена UI остаются неподключёнными.

## Граница планировщика длинного источника

`core/contract-review-plan.js` планирует и проверяет исходные пакеты. Он не содержит вызовов модели, сетевых запросов, исполнителя цепочки, изменения договора, правовых выводов или рейтинга рисков.

```js
const plan = planContractReview({document, request, options, context});
```

Если полный запрос помещается, `route: 'whole_document'` сохраняет исходные messages однопроходного preflight. Иначе `route: 'indexed_document'` строит source-index batches. Каждый пункт включён целиком либо, если он один не помещается, разделён на последовательные точные фрагменты. Переносы, пробелы и символы не нормализуются. Граница не разрывает Unicode surrogate pair; смещения заданы в UTF-16. У каждого фрагмента есть реальные document/clause ID, глобальный алиас, исходный SHA, SHA фрагмента и start/end. Конкатенация фрагментов каждого пункта обязана совпасть с полным оригиналом.

У каждого source-index шага сохранены точные messages, byte count, SHA запроса, fragment IDs и options. Полный sourceId и sourceSha256 входят в user payload и отпечаток каждого запроса: одинаковый первый фрагмент не даёт повторно привязать ответ к другому договору или договору с изменённым хвостом. Все такие запросы проходят фактическую проверку ≤24 000 байт. План глубоко заморожен и имеет `planSha256`; производные функции проверяют отпечаток, включая после JSON roundtrip. Ни один фрагмент не помечается прочитанным моделью: все стадии имеют `planned`/`awaiting...`, `modelCalls: 0`.

Оригинал и API-ключи не смешиваются: plan хранит source/instructions, но не `request.settings` и не credentials. Пользовательский текст договора остаётся чувствительными данными; это не разрешение публиковать plan.

## Индекс, пары и реальный бюджет

`validateReviewIndex(plan, {batchId, inputSha256, sourceSha256, response})` требует ровно одну запись для каждого фрагмента своего batch. Нельзя пропустить фрагмент, повторить его, сослаться на чужой batch или изменить отпечаток запроса. Envelope.sourceSha256 обязателен и должен совпадать с полным snapshot. Производные entries проверенного envelope не принимаются на доверие: они вычисляются заново из его raw response. Каждое наблюдение имеет exact unique quote внутри своего фрагмента; код добавляет исходные IDs, SHA и глобальные смещения. Метки `definition`, `reference`, `priority` остаются **черновыми интерпретациями модели**, а не обнаруженными кодом юридическими фактами. Пустой список наблюдений допускается и не означает отсутствия условий. Неполный ответ отклоняется с `REVIEW_PLAN_INDEX_INCOMPLETE`.

Индексы не принимаются за оригинал для окончательного разбора. План содержит компактное расписание всех неупорядоченных пар индексных batch, включая диагональные пары. `reviewPairSchedule(plan, {offset, limit})` возвращает страницу расписания; limit — размер страницы, не предел анализа. `N(N+1)/2` — число парных шагов, без скрытого пропуска «неудобных» пар.

```js
const pair = materializeReviewPair(plan, {
  position: 1,
  indexResponses: [firstActualBatchResponse, secondActualBatchResponse]
});
// status: planned | blocked
```

Размер будущего model response неизвестен при исходном планировании. Поэтому pair fit честно отмечен `conditional_on_actual_validated_indexes`. После получения **реальных** индексов materializer повторно валидирует их и считает полный запрос. Если он превышает 24 КБ, возвращается `status: 'blocked'`, `reason: 'actual_index_pair_context_overflow'`, inputBytes, batchIds и SHA попытки, а `messages: null`. Запрос не отправляется и индекс не ужимается. Автоматическое перепаковывание/повторы в этой версии отсутствуют.

Контролируемый пример `output/review-planner/controlled-cost-report-r2.json`: 180 000 символов, 359 769 байт текста, 60 пунктов → 20 source-index batches и 210 пар, **230 плановых вызовов до разборов кандидатов**. Максимальный source-index запрос — 19 424 байт. Это прозрачная верхняя последовательность для выбранной стратегии, не выполненная работа и не обещание полного смыслового покрытия. Число evidence-review вызовов неизвестно до появления кандидатов. Перед исполнителем нужен отдельный бюджет запуска и понятное подтверждение объёма работы; интерфейс пока не подключён.

## Определения и отсылки

Контекст задаётся явно, а не угадывается по словам:

```js
context = {
  definitionClauseIds: ['existing-definition-clause'],
  priorityClauseIds: ['existing-priority-clause'],
  links: [{
    id: 'reference-1', fromClauseId: 'existing-source-clause',
    toClauseId: 'existing-target-clause', // null для неразрешённой ссылки
    kind: 'reference', // definition | reference | priority | external_reference
    quote: 'точная уникальная цитата в fromClauseId',
    label: 'Пояснение выбора для проверки'
  }]
};
```

Каждый ID должен реально существовать в captured source. Для link обязательна точная уникальная исходная цитата. Внешняя ссылка не может иметь внутренний target ID. Связь target с юридическим смыслом цитаты этим не доказывается: `declared_target_not_semantically_verified`. Списки определений и приоритета — explicit selection, не «найдены все определения». `definitionsComplete` и `referencesComplete` всегда false.

`planReviewEvidenceBundle(plan, {id, focusClauseIds})` извлекает полные оригиналы focus, выбранные определения/приоритет и транзитивное замыкание известных target links. Цикл ссылок не зацикливает планировщик. Неизвестные приложения/отсылки остаются в `unresolvedDependencies` вместе с исходными цитатами. Если целый набор не помещается, `original_dependency_bundle_context_overflow` содержит все включённые IDs/sourcePositions и точный размер; prompt не сокращается и `messages: null`.

## Кандидаты и разбор выбранных оригиналов

`core/contract-review-evidence.js` — отдельный чистый адаптер. Он не запускает модель и не подключён к UI/engine. Однопроходный модуль и планировщик сохранены без изменений.

```js
const candidateInput = {
  position: pairPosition,
  sourceSha256: plan.source.sha256,
  pairInputSha256: actualPair.inputSha256,
  indexResponses: actualIndexEnvelopes,
  response: {
    candidates: [{observationIds: ['I1:F2:O1', 'I3:F10:O1'], question: '…'}],
    outputComplete: true
  }
};
const checked = validateReviewCandidates(plan, candidateInput);
const candidateId = checked.candidates[0].id; // назначен кодом
const bundle = prepareCandidateEvidence(plan, {candidateInput, candidateId});
// status: planned | blocked; здесь вызова модели нет
const review = validateReviewEvidence(plan, {
  candidateInput, candidateId, sourceSha256: plan.source.sha256,
  bundleInputSha256: bundle.inputSha256, response: actualEvidenceResponse
});
const text = renderReviewEvidence(review);
```

Кандидат проверяется против **заново материализованного точного парного запроса** и его исходных индексов. `sourceSha256` и `pairInputSha256` обязательны. Допустимы только реальные observation IDs из этой пары; неизвестные/чужие ID и повтор ID внутри кандидата отвергаются. Повторный кандидат с тем же набором наблюдений также отклоняется, даже при другом вопросе. Наблюдение может участвовать в разных неповторяющихся наборах. Модель не задаёт IDs договоров/пунктов: `focusClauseIds` вычисляются по сохранённым наблюдениям в исходном порядке. Производные entries в присланном index envelope игнорируются и пересоздаются из raw response.

`prepareCandidateEvidence` сначала повторяет эту проверку, затем получает полные focus-пункты и замыкание **явно выбранных** зависимостей через замороженный планировщик. В точный payload дополнительно входят source ID/SHA и черновой вопрос/ID кандидата. Реальный размер пересчитывается после этих полей: прежний помещавшийся bundle может получить `candidate_evidence_context_overflow`. В таком случае сохраняются все исходные позиции и bytes/SHA, `messages:null`; текст не обрезается. После иной формулировки вопроса или удаления включённого определения/отсылки прежний SHA запроса не подходит.

Цитаты ответа используют глобальные алиасы полного snapshot. Например, bundle из C2/C8/C10/C11/C12 остаётся именно таким, а не превращается в C1…C5. Перед общим валидатором стоит проверка разрешённых алиасов выбранного набора. Ссылка на реальный, но не переданный здесь пункт отклоняется. После этой границы цитата проверяется по полному immutable source: сохраняются реальные IDs, исходный номер, SHA пункта и точные UTF-16 start/end. Переносы, цифры и условия не нормализуются.

Общая схема findings прежняя, но whole-document coverage и renderer **не используются**. Новый результат имеет `contextScope:'selected_original_evidence_bundle'`, списки включённых/цитированных/нецитированных включённых/исключённых пунктов, focus IDs, полные `sourcePositions`, выбранные зависимости и unresolved ссылки. `selectedInputComplete` означает наличие целых выбранных пунктов в подготовленном запросе; это не утверждение о всём договоре или выполнении сетевого вызова. `semanticCompletenessEstablished`, `globalAbsenceEstablished`, `definitionsComplete`, `referencesComplete` всегда false. Вопросы кандидатов и findings остаются `model_draft`.

`outputComplete:false` вызывает отдельную ошибку `REVIEW_CANDIDATES_INCOMPLETE` с `partialCandidates` либо `REVIEW_EVIDENCE_INCOMPLETE` с `partialReview`. Неполный список кандидатов нельзя продвинуть в evidence-шаг; частичный evidence-результат можно показать только с явной отметкой незавершённости. `outputComplete:true`, включая пустой ответ, подтверждает лишь заявление модели о конце своего ответа, **не полноту смыслового поиска**. Ошибки источника, формы, цитат и бюджета сохраняются как технические отказы.

Scoped renderer пишет «Проект разбора выбранного набора», показывает число включённых пунктов относительно полного источника, неразрешённые зависимости и все поля условного риска/обеих сторон конфликта. `fact` озаглавлен «Интерпретация выбранного условия»: точная цитата не превращает свободное statement модели в установленный факт. Не используется фраза «Все пункты переданы…». Пустые findings не трактуются как отсутствие риска. Показ после JSON roundtrip проверяет `validationSha256`; эта сумма выявляет изменение сохранённого объекта, **не является подписью или доказательством вызова модели**. Будущий executor обязан связывать envelope с собственным журналом actual request/response; сами эти чистые функции не могут доказать происхождение переданного response.

13 дополнительных controlled browser-bundle tests проверяют связь с точным источником/парой, чужие и повторные IDs, sparse aliases, исходные смещения/SHA, попытку убрать зависимость, замену вопроса, оба уровня evidence overflow и actual pair overflow, незавершённые ответы и scoped render. Сеть и модель в этих тестах не вызываются; правильность толкования не устанавливается.

## Что ещё не реализовано

- Исполнитель source-index → pair discovery → candidate validation → evidence review, checkpoint/resume и агрегированный журнал `completed/failed/blocked/skipped`. Сейчас материализация возвращает явный blocker; его выполнение и сохранение ещё не подключены.
- Самостоятельное обнаружение всех определений, внешних приложений и отсылок. Выбор зависимостей сейчас явно предоставляется вызывающим кодом/оператором и не считается исчерпывающим.
- Исполнитель и progress adapter для scoped evidence bundles. **Нельзя передавать subset в прежние `runContractReview`/`renderContractReview`**: для него реализован отдельный validator/render, но выполнение/прогресс ещё отсутствуют, `executionImplemented:false`.
- Перепланирование фактически слишком большого pair/evidence пакета. Сейчас это явный отказ конкретного шага. Никакой этап не может превратить blocked в completed или сделать глобальный вывод об отсутствии условия.
- Смысловая приемка на контрольных парах и длинных договорах. Все индексы и все их пары по-прежнему могут пропустить связь, неверно понять условие или сгенерировать ложный вывод. Структурное покрытие исходника не равно полноте анализа.

11 дополнительных controlled browser-bundle tests проверяют lossless 52-clause coverage, один oversized Unicode clause, численную стоимость/полное расписание пар, определения/циклы/внешние unknown, actual index binding, cross-document replay с одинаковым первым пакетом, изменение хвоста и оба overflow paths. Они не вызывают модель.
