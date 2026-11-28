# Изолированный кандидат разбора договора

Работа находится только в ветке `work/contract-review`. `core/contract-review.js` — побайтовая копия исходного `contract-workbench/server/contract-review.js`, SHA-256 `6b329c76028740a6c059abc4ae747924f5bebe329ad39a24421cb601a0368dc8`. Порт сохраняет однопроходный prompt, валидатор и форму результата. `src/review-core.js` — отдельный браузерный вход; он не импортируется `app.js` или действующим engine. Задача `risks` не заменена. Из этого переноса не следует смысловая готовность модели.

```js
import {
  preflightContractReview, runContractReview,
  validateContractReview, renderContractReview,
  planContractReview, validateReviewIndex,
  reviewPairSchedule, materializeReviewPair, planReviewEvidenceBundle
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

## Что ещё не реализовано

- Исполнитель source-index → pair discovery → candidate validation → evidence review, checkpoint/resume и агрегированный журнал `completed/failed/blocked/skipped`. Сейчас материализация возвращает явный blocker; его выполнение и сохранение ещё не подключены.
- Валидатор ответа поиска кандидатов и связывание выбранных observation IDs с candidate evidence. Планировщик не принимает модельное описание кандидата за подтверждённый конфликт.
- Самостоятельное обнаружение всех определений, внешних приложений и отсылок. Выбор зависимостей сейчас явно предоставляется вызывающим кодом/оператором и не считается исчерпывающим.
- Scope-specific validator/render/progress adapter для evidence bundles. **Нельзя передавать subset в прежние `runContractReview`/`renderContractReview` и показывать фразу о целом договоре.** Bundle prompt явно говорит `NOT the whole contract`; `executionImplemented:false`. Будущий валидатор обязан ограничить цитаты включёнными исходными алиасами, раскрыть их по полному immutable snapshot и сохранить `selected_original_evidence_bundle` в coverage/output. Он не должен перенумеровывать глобальные C-алиасы как новый договор.
- Перепланирование фактически слишком большого pair/evidence пакета. Сейчас это явный отказ конкретного шага. Никакой этап не может превратить blocked в completed или сделать глобальный вывод об отсутствии условия.
- Смысловая приемка на контрольных парах и длинных договорах. Все индексы и все их пары по-прежнему могут пропустить связь, неверно понять условие или сгенерировать ложный вывод. Структурное покрытие исходника не равно полноте анализа.

11 дополнительных controlled browser-bundle tests проверяют lossless 52-clause coverage, один oversized Unicode clause, численную стоимость/полное расписание пар, определения/циклы/внешние unknown, actual index binding, cross-document replay с одинаковым первым пакетом, изменение хвоста и оба overflow paths. Они не вызывают модель.
