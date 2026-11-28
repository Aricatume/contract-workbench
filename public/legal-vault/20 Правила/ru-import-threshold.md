---
kind: rule
id: ru-import-threshold
task: compliance
title: Порог учёта импортного контракта
atomIds:
  - ru-181i-4.3-import-threshold
when:
  op: all
  items:
    - op: eq
      fact: buyerResidency
      value: RU
    - op: eq
      fact: sellerResidency
      value: nonRU
    - op: eq
      fact: goodsDirection
      value: import_to_ru
    - op: eq
      fact: mixedContract
      value: no
    - op: rub_gte
      amountFact: amount
      currencyFact: currency
      equivalentFact: rubEquivalent
      value: "3000000"
applicableText: По заявленным фактам сумма обязательств по импортному контракту достигает порога 3 млн рублей. Рублёвый эквивалент и условия охвата требуют проверки по документам.
notApplicableText: По заявленным фактам условие этого ограниченного правила не выполнено. Это не вывод об отсутствии иных обязанностей валютного контроля.
questions:
  - fact: buyerResidency
    text: Покупатель — резидент РФ?
  - fact: sellerResidency
    text: Продавец — нерезидент РФ?
  - fact: goodsDirection
    text: Товар ввозится в РФ?
  - fact: mixedContract
    text: Договор содержит только поставку товара, без работ/услуг и иных смешанных обязательств?
  - fact: amount
    text: Какова определённая общая сумма обязательств по контракту, а не сумма одного платежа?
  - fact: currency
    text: В какой валюте выражена сумма контракта?
  - fact: rubEquivalent
    text: Каков рублёвый эквивалент по курсу Банка России на дату заключения или последнего изменения суммы?
checklist:
  - Проверить, что сумма относится ко всему контракту, а не к отдельной спецификации или платежу.
  - Для валютной суммы подтвердить курс и дату пересчёта документами; приложение курс не загружает.
  - Не применять правило к неопределённой сумме, смешанному договору, специальным участникам и схемам расчётов.
review:
  status: reviewed
  reviewedBy: "Codex: сверка официальных первоисточников; не экспертиза юриста"
  reviewedAt: 2026-11-28
  reviewDue: 2026-12-04
---

# Порог учёта импортного контракта

Условие в YAML — единственный исполняемый вариант. Интерпретатор использует только разрешённые операции, без eval и выполнения кода из карточки. Все факты — заявления пользователя.

- [[10 Нормы/ru-181i-4.3-import-threshold]]

[[00 Главная]] · [[90 Процесс/Проверка и допуск]]
