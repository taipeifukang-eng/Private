<script setup lang="ts">
import type { ApprovalForm } from "../../lib/pharmacist-guarantee-view";
defineProps<{ modelValue: ApprovalForm; title: string }>();
</script>
<template>
  <fieldset data-approval>
    <legend>{{ title }}</legend>
    <label>同意經理<input v-model="modelValue.approver" data-approver maxlength="50" /></label>
    <label>同意日期<input v-model="modelValue.approved_on" data-approved-on type="date" /></label>
    <label>原因<textarea v-model="modelValue.reason" data-reason rows="2" maxlength="500"></textarea></label>
  </fieldset>
</template>
