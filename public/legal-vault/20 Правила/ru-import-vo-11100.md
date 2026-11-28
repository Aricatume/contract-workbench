---
kind: rule
id: ru-import-vo-11100
task: codes
title: Кандидат 11100 — авансовый платёж за импорт
atomIds:
  - ru-181i-app1-11100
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
      value: advance
applicableText: По заявленным фактам 11100 — кандидат для указанного авансового платежа за импортируемые товары. Это не код всего договора и не код ТН ВЭД; необходимо исключить расчёты группы 23.
notApplicableText: Условия кандидата 11100 не выполнены по заявленным фактам. Другой код автоматически не подобран.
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
    text: Этот конкретный платёж является авансом или оплатой с отсрочкой?
checklist:
  - Проверить назначение именно рассматриваемого платежа и условия договора.
  - Проверить исключение группы 23 и согласовать код с банком.
review:
  status: reviewed
  reviewedBy: "Codex: сверка официальных первоисточников; не экспертиза юриста"
  reviewedAt: 2026-11-28
  reviewDue: 2026-12-04
---

# Кандидат 11100 — авансовый платёж за импорт

Условие в YAML — единственный исполняемый вариант. Интерпретатор использует только разрешённые операции, без eval и выполнения кода из карточки. Все факты — заявления пользователя.

- [[10 Нормы/ru-181i-app1-11100]]

[[00 Главная]] · [[90 Процесс/Проверка и допуск]]
