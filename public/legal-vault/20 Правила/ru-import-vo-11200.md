---
kind: rule
id: ru-import-vo-11200
task: codes
title: Кандидат 11200 — отсрочка за уже ввезённые товары
atomIds:
  - ru-181i-app1-11200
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
    - op: eq
      fact: paymentType
      value: deferred
    - op: eq
      fact: goodsImported
      value: yes
applicableText: По заявленным фактам 11200 — кандидат для платежа с отсрочкой за товары, уже ввезённые в РФ. Факт ввоза должен быть подтверждён; отгрузка и приёмка сами по себе его не устанавливают.
notApplicableText: Условия кандидата 11200 не выполнены по заявленным фактам. Это не подбор альтернативного кода.
questions:
  - fact: buyerResidency
    text: Покупатель — резидент РФ?
  - fact: sellerResidency
    text: Продавец — нерезидент РФ?
  - fact: goodsDirection
    text: Товар ввозится в РФ?
  - fact: mixedContract
    text: Договор содержит только поставку товара, без работ/услуг и иных смешанных обязательств?
  - fact: paymentType
    text: Нерезидент предоставил отсрочку оплаты именно этого платежа?
  - fact: goodsImported
    text: Товар уже фактически ввезён в РФ и это подтверждается документами?
checklist:
  - Подтвердить факт ввоза и условие отсрочки, а не только отгрузку или приёмку.
  - Исключить группу 23; ТН ВЭД и таможенные документы набором не классифицируются.
review:
  status: reviewed
  reviewedBy: "Codex: сверка официальных первоисточников; не экспертиза юриста"
  reviewedAt: 2026-11-28
  reviewDue: 2026-12-04
---

# Кандидат 11200 — отсрочка за уже ввезённые товары

Условие в YAML — единственный исполняемый вариант. Интерпретатор использует только разрешённые операции, без eval и выполнения кода из карточки. Все факты — заявления пользователя.

- [[10 Нормы/ru-181i-app1-11200]]

[[00 Главная]] · [[90 Процесс/Проверка и допуск]]
