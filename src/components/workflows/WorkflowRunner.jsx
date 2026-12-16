import React, { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ArrowRight, ArrowLeft, CheckCircle2, Loader2, Info, FileCheck, Check, Sparkles, Upload, X, Calendar, AlertCircle, Lock, Save, GitBranch } from "lucide-react";
import { base44 } from "@/api/base44Client";
import AIWorkflowHelper from "../ai/AIWorkflowHelper";
import BeneficiaryInputRenderer from "../accounts/BeneficiaryInputRenderer";
import ControllingPersonInputRenderer from "../accounts/ControllingPersonInputRenderer";
import MultiFieldRenderer from "./MultiFieldRenderer";
import CountrySelect from "../shared/CountrySelect";
import { getFieldValue as getFieldValueUtil } from "./workflowRunnerFieldUtils";
import { evaluateSingleCondition as evalCondition, evaluateConditionalLogic as evalConditionalLogic } from "./workflowRunnerLogic";
import { computePrefillAnswers, evaluateDateDifference, isDerivedAnswerStep, refreshDerivedPrefills } from "./workflowPrefillUtils";
import { resolveRequestedDate, validateDateReceived, computeSelfCertDateBounds, validateSelfCertFieldDates } from "./workflowValidationUtils";
import { toDisplayDate } from "@/lib/dateUtils";
import WorkflowIntroFields from "./WorkflowIntroFields";
import VoiceWorkflowAssistant from "../ai/VoiceWorkflowAssistant";
import WorkflowRunnerPreviousAnswers from "./WorkflowRunnerPreviousAnswers";
import DateInput from "@/components/ui/date-input";
import { toggleMultiChoiceValue } from "@/lib/multiChoiceUtils";
import WorkflowVisualizer from "./WorkflowVisualizer";
import { useTenantFeatureFlag } from "@/hooks/useTenantFeatureFlag";
export default function WorkflowRunner({ workflow, initialData, onComplete, onCancel, accountId, entityId, onSaveAndExit, initialDraftState }) {
  const [currentStepIndex, setCurrentStepIndex] = useState(initialDraftState?.currentStepIndex ?? 0);
  const [answers, setAnswers] = useState(initialDraftState?.answers ?? {});
  const [prefilledSteps, setPrefilledSteps] = useState(
    initialDraftState?.lockedSteps ? new Set(initialDraftState.lockedSteps) : new Set()
  );
  // answerHistory: { [step_id]: [valueIteration0, valueIteration1, ...] }
  // Append-only — records every distinct submitted answer per step visit in order,
  // so WorkflowRunnerPreviousAnswers can show the correct value per loop iteration.
  const [answerHistory, setAnswerHistory] = useState(initialDraftState?.answerHistory ?? {});
  const isDraftResume = !!initialDraftState;
  const [mappedEntityData, setMappedEntityData] = useState(null);
  const [mappedEntityType, setMappedEntityType] = useState(null);
  const [mappedEntityId, setMappedEntityId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState(initialDraftState?.history ?? []);
  const [showAIHelper, setShowAIHelper] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState({});
  const [dragActive, setDragActive] = useState({});
  const [showSummary, setShowSummary] = useState(false);
  const [completedPath, setCompletedPath] = useState([]);
  const [isRfiTypeA, setIsRfiTypeA] = useState(false);
  const [showFlowchart, setShowFlowchart] = useState(false);
  const flowchartEnabled = useTenantFeatureFlag('flowchart_view');

  const currentStep = workflow.steps[currentStepIndex];
  const isLastStep = currentStepIndex === workflow.steps.length - 1;

  // Build occurrence-aware answer key: stepId + how many times it's already in history
  const getAnswerKey = (stepId) => {
    const occurrencesSoFar = history.filter(id => id === stepId).length;
    return occurrencesSoFar > 0 ? `${stepId}__iter${occurrencesSoFar}` : stepId;
  };

  const handleAnswer = (stepId, answer) => {
    const key = getAnswerKey(stepId);
    setAnswers(prev => ({ ...prev, [key]: answer }));
  };

  useEffect(() => {
    const loadMappedEntityData = async () => {
      if (!workflow || (!accountId && !entityId)) return;
      let entityType = accountId ? "Account" : "Entity";
      let id = accountId || entityId;
      const records = accountId
        ? await base44.entities.Account.filter({ id: accountId })
        : await base44.entities.Entity.filter({ id: entityId });
      const entityData = records[0];
      if (entityData) {
        setMappedEntityData(entityData);
        setMappedEntityType(entityType);
        setMappedEntityId(id);

        // Prefill from primary entity (Account or Entity)
        // Pass empty stepAnswers here — on initial load no steps have been answered yet.
        // date_difference prefills will be computed dynamically as steps are answered.
        const primaryPrefill = await computePrefillAnswers(workflow, entityData, entityType, {});

        // If primary is Account, also prefill from the related Entity (e.g. fi_type mapped to Entity)
        let secondaryPrefill = {};
        if (accountId && entityData.entity_id) {
          const entityRecords = await base44.entities.Entity.filter({ id: entityData.entity_id });
          if (entityRecords[0]) {
            secondaryPrefill = await computePrefillAnswers(workflow, entityRecords[0], "Entity", {});
            // Check if the RFI entity is Investment Entity Type A
            const rfiTypeA = entityRecords[0].fi_type === 'investment_entity_type_a' || entityRecords[0].fi_type === 'type_a';
            setIsRfiTypeA(rfiTypeA);
          }
        }

        const mergedPrefill = { ...primaryPrefill, ...secondaryPrefill };
        setAnswers(prev => ({ ...prev, ...mergedPrefill }));
        // Lock steps that have a non-empty prefilled value AND read_only !== false
        const lockable = Object.entries(mergedPrefill)
          .filter(([k, v]) => {
            if (v === null || v === undefined || v === '') return false;
            const stepId = k.includes('__iter') ? k.split('__iter')[0] : k;
            const step = workflow.steps.find(s => s.step_id === stepId);
            return step?.mapped_field?.read_only !== false;
          })
          .map(([k]) => k);
        setPrefilledSteps(new Set(lockable));
      }
    };
    if (!isDraftResume) {
      loadMappedEntityData();
    } else {
      // On draft resume, still load entity data for context but skip prefill
      const loadEntityOnly = async () => {
        if (!workflow || (!accountId && !entityId)) return;
        const records = accountId
          ? await base44.entities.Account.filter({ id: accountId })
          : await base44.entities.Entity.filter({ id: entityId });
        const entityData = records[0];
        if (entityData) {
          setMappedEntityData(entityData);
          setMappedEntityType(accountId ? "Account" : "Entity");
          setMappedEntityId(accountId || entityId);
          // Always refresh balance-derived answers from the live account, even on draft resume
          if (accountId) {
            const { answers: derived, cleared } = refreshDerivedPrefills(workflow, entityData);
            setAnswers(prev => {
              const next = { ...prev, ...derived };
              cleared.forEach(id => { delete next[id]; });
              return next;
            });
            setPrefilledSteps(prev => {
              const next = new Set(prev);
              cleared.forEach(id => next.delete(id));
              Object.keys(derived).forEach(id => {
                const st = workflow.steps.find(s => s.step_id === id);
                if (st?.mapped_field?.read_only !== false) next.add(id);
              });
              return next;
            });
          }
          if (accountId && entityData.entity_id) {
            const entityRecords = await base44.entities.Entity.filter({ id: entityData.entity_id });
            if (entityRecords[0]) {
              const rfiTypeA = entityRecords[0].fi_type === 'investment_entity_type_a' || entityRecords[0].fi_type === 'type_a';
              setIsRfiTypeA(rfiTypeA);
            }
          }
        }
      };
      loadEntityOnly();
    }
  }, [workflow, accountId, entityId]);

  const handleNext = async () => {
    const answerKey = getAnswerKey(currentStep.step_id);
    const answer = answers[answerKey];

    // Append this answer into the per-step history array (append-only for loop tracking).
    // IMPORTANT: We compute expectedIdx from the CURRENT history (before setHistory is called below),
    // which equals the number of times this step has already been visited in prior iterations.
    // history.filter gives us how many times this stepId is already in the history array —
    // that is exactly the index slot we need to fill for this iteration.
    // We use a functional updater to read from the latest history state snapshot.
    const expectedIdx = history.filter(id => id === currentStep.step_id).length;
    setAnswerHistory(prev => {
      const existing = prev[currentStep.step_id] || [];
      // Only append/update if this exact index is not yet recorded (prevents double-appending on re-render)
      if (existing.length <= expectedIdx) {
        const updated = [...existing];
        updated[expectedIdx] = answer;
        return { ...prev, [currentStep.step_id]: updated };
      }
      // If already recorded for this iteration, overwrite to ensure latest answer is stored
      // (handles case where user changed answer before clicking Next)
      const updated = [...existing];
      updated[expectedIdx] = answer;
      return { ...prev, [currentStep.step_id]: updated };
    });
    
    // Debug omitted for brevity
    
    if (currentStep.question_type === 'address_input' && answer) {
      try {
        const addressConfig = currentStep.address_config || {};
        const targetField = addressConfig.target_field || 'current_address';
        
        if (targetField === 'controlling_person_address' && initialData?.controlling_person?.id) {
          const controllingPersonId = initialData.controlling_person.id;
          
          await base44.entities.ControllingPerson.update(controllingPersonId, {
            address: {
              street: answer.street,
              city: answer.city,
              state: answer.state,
              postal_code: answer.postal_code,
              country: answer.country
            }
          });
          
          // Update tax residencies if tax_residence_country provided
          const taxResCountry = answer.tax_residence_country || answer.country;
          if (taxResCountry) {
            const persons = await base44.entities.ControllingPerson.filter({ id: controllingPersonId });
            const existingTaxResidencies = persons[0]?.tax_residencies || [];
            
            const existingIndex = existingTaxResidencies.findIndex(
              tr => tr.country?.toLowerCase() === taxResCountry.toLowerCase()
            );
            
            let updatedTaxResidencies;
            if (existingIndex !== -1) {
              updatedTaxResidencies = [...existingTaxResidencies];
              updatedTaxResidencies[existingIndex] = {
                ...updatedTaxResidencies[existingIndex],
                country: taxResCountry,
                tin: answer.tin || updatedTaxResidencies[existingIndex].tin
              };
            } else {
              updatedTaxResidencies = [
                ...existingTaxResidencies,
                {
                  country: taxResCountry,
                  tin: answer.tin || "",
                  tin_unavailable_reason: null
                }
              ];
            }
            
            await base44.entities.ControllingPerson.update(controllingPersonId, {
              tax_residencies: updatedTaxResidencies
            });
          }
          
          await base44.entities.ControllingPerson.filter({ id: controllingPersonId });
        }
        else if (accountId) {
          const addressUpdate = {
            [targetField]: {
              street: answer.street,
              city: answer.city,
              state: answer.state,
              postal_code: answer.postal_code,
              country: answer.country
            }
          };
          
          await base44.entities.Account.update(accountId, addressUpdate);
          if (answer.tin && answer.country) {
            const currentAccount = await base44.entities.Account.filter({ id: accountId });
            const existingTaxResidencies = currentAccount[0]?.tax_residencies || [];
            
            const existingIndex = existingTaxResidencies.findIndex(
              tr => tr.country?.toLowerCase() === answer.country.toLowerCase()
            );
            
            let updatedTaxResidencies;
            if (existingIndex !== -1) {
              updatedTaxResidencies = [...existingTaxResidencies];
              updatedTaxResidencies[existingIndex] = {
                ...updatedTaxResidencies[existingIndex],
                country: answer.country,
                tin: answer.tin
              };
            } else {
              updatedTaxResidencies = [
                ...existingTaxResidencies,
                {
                  country: answer.country,
                  tin: answer.tin,
                  tin_unavailable_reason: null
                }
              ];
            }
            
            await base44.entities.Account.update(accountId, {
              tax_residencies: updatedTaxResidencies
            });
          }
          
          const updatedAccounts = await base44.entities.Account.filter({ id: accountId });
          if (updatedAccounts[0]) {
            setMappedEntityData(updatedAccounts[0]);
          }
        }
      
      } catch (error) {
        console.error('[ADDRESS INPUT] Error updating address and tax residencies:', error);
        alert('Failed to update address and tax residency: ' + error.message);
      }
    }
    
    if (currentStep.post_completion_actions && currentStep.post_completion_actions.length > 0) {
      const afterStepActions = currentStep.post_completion_actions.filter(
        action => (action.execution_timing || "after_step") === "after_step"
      );
      if (afterStepActions.length > 0) {
        console.log(`\n[POST-COMPLETION ACTIONS] Executing ${afterStepActions.length} "after_step" action(s) for step: ${currentStep.step_title}`);
        await executePostCompletionActions(afterStepActions);
      }
    }
    
    setHistory(prev => [...prev, currentStep.step_id]);
    
    if (currentStep.question_type === 'multiple_choice' && 
        currentStep.conditional_logic?.multi_choice_routing_groups && 
        currentStep.conditional_logic.multi_choice_routing_groups.length > 0 && 
        Array.isArray(answer)) {
      for (const group of currentStep.conditional_logic.multi_choice_routing_groups) {
        let groupMatches = group.group_operator === 'AND';
        
        for (const condition of group.conditions) {
          let conditionMet = false;
          
          if (condition.condition_type === 'selected_options') {
            conditionMet = answer.some(selectedOpt => condition.option_values?.includes(selectedOpt));
          } else if (condition.condition_type === 'selection_count') {
            const count = answer.length;
            switch (condition.count_operator) {
              case '=': conditionMet = count === condition.count_value; break;
              case '!=': conditionMet = count !== condition.count_value; break;
              case '>': conditionMet = count > condition.count_value; break;
              case '<': conditionMet = count < condition.count_value; break;
              case '>=': conditionMet = count >= condition.count_value; break;
              case '<=': conditionMet = count <= condition.count_value; break;
            }
          } else if (condition.condition_type === 'field_comparison') {
            conditionMet = await evaluateSingleCondition(condition, answers);
          }
          
          if (group.group_operator === 'AND') {
            groupMatches = groupMatches && conditionMet;
            if (!groupMatches) break;
          } else {
            groupMatches = groupMatches || conditionMet;
            if (groupMatches) break;
          }
        }
        
        if (groupMatches) {
          const nextIndex = workflow.steps.findIndex(s => s.step_id === group.next_step);
          if (nextIndex !== -1) {
            navigateToStep(nextIndex, group.next_step);
            return;
          }
        }
      }
      
      // If no groups matched, check for false_step on last group or use default
      const lastGroup = currentStep.conditional_logic.multi_choice_routing_groups[currentStep.conditional_logic.multi_choice_routing_groups.length - 1];
      if (lastGroup?.false_step) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === lastGroup.false_step);
        if (nextIndex !== -1) {
          navigateToStep(nextIndex, lastGroup.false_step);
          return;
        }
      }
      if (currentStep.conditional_logic.multi_choice_default_step) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === currentStep.conditional_logic.multi_choice_default_step);
        if (nextIndex !== -1) {
          navigateToStep(nextIndex, currentStep.conditional_logic.multi_choice_default_step);
          return;
        }
      }
    }
    
    if (currentStep.question_type === 'multiple_choice' && 
        currentStep.conditional_logic?.option_values && 
        currentStep.conditional_logic.option_values.length > 0 && 
        Array.isArray(answer)) {
      const matchFound = answer.some(selectedOpt => currentStep.conditional_logic.option_values.includes(selectedOpt));
      const nextStepId = matchFound 
        ? currentStep.conditional_logic.option_values_next_step 
        : currentStep.conditional_logic.option_values_else_step;
      
      if (nextStepId) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === nextStepId);
        if (nextIndex !== -1) {
          navigateToStep(nextIndex, nextStepId);
          return;
        } else {
          console.error(`Next step "${nextStepId}" NOT FOUND in workflow!`);
        }
      }
    }

    // Selection count branching (also applies if config exists even when the flag wasn't set)
    if (currentStep.question_type === 'multiple_choice' && 
        Array.isArray(answer) &&
        currentStep.conditional_logic?.selection_count_value !== undefined &&
        currentStep.conditional_logic?.selection_count_value !== null &&
        (currentStep.conditional_logic?.selection_count_next_step || currentStep.conditional_logic?.selection_count_else_step)) {
      
      const selectionCount = answer.length;
      const targetCount = currentStep.conditional_logic.selection_count_value || 0;
      const operator = currentStep.conditional_logic.selection_count_operator || '=';
      
      let conditionMet = false;
      switch (operator) {
        case '=':
        case 'equals':
          conditionMet = selectionCount === targetCount;
          break;
        case '!=':
        case 'not_equals':
          conditionMet = selectionCount !== targetCount;
          break;
        case '>':
        case 'greater_than':
          conditionMet = selectionCount > targetCount;
          break;
        case '<':
        case 'less_than':
          conditionMet = selectionCount < targetCount;
          break;
        case '>=':
        case 'greater_than_or_equal':
          conditionMet = selectionCount >= targetCount;
          break;
        case '<=':
        case 'less_than_or_equal':
          conditionMet = selectionCount <= targetCount;
          break;
        default:
          console.error(`Unknown selection count operator: "${operator}"`);
      }
      
      const nextStepId = conditionMet 
        ? currentStep.conditional_logic.selection_count_next_step 
        : currentStep.conditional_logic.selection_count_else_step;
      
      if (nextStepId) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === nextStepId);
        if (nextIndex !== -1) {
          navigateToStep(nextIndex, nextStepId);
          return;
        } else {
          console.error(`Next step "${nextStepId}" NOT FOUND in workflow steps!`);
        }
      }
    }
    
    if (currentStep.conditional_logic) {
      const nextStepId = await evaluateConditionalLogic(currentStep.conditional_logic, answer, answers);
      
      if (nextStepId) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === nextStepId);
        if (nextIndex !== -1) {
          navigateToStep(nextIndex, nextStepId);
          return;
        }
      }
    }

    if (currentStep.question_type === 'yes_no' || currentStep.question_type === 'single_choice') {
      const selectedOption = currentStep.options?.find(opt => opt.value === answer);
      if (selectedOption?.next_step) {
        const nextIndex = workflow.steps.findIndex(s => s.step_id === selectedOption.next_step);
        if (nextIndex !== -1) { navigateToStep(nextIndex, selectedOption.next_step); return; }
      }
    }

    if (currentStep.default_next_step) {
      const nextIndex = workflow.steps.findIndex(s => s.step_id === currentStep.default_next_step);
      if (nextIndex !== -1) { navigateToStep(nextIndex, currentStep.default_next_step); return; }
    }

    if (isActionNode(currentStep)) {
      setCompletedPath([...new Set([...history, currentStep.step_id])]);
      setShowSummary(true);
      return;
    }
    if (currentStepIndex < workflow.steps.length - 1) {
      setCurrentStepIndex(currentStepIndex + 1);
    } else {
      setCompletedPath([...new Set([...history, currentStep.step_id])]);
      setShowSummary(true);
    }
  };

  // Navigate forward to a step index.
  // Only clear the destination step's stored answer if this is a GENUINELY NEW loop iteration —
  // i.e. the number of times nextStepId appears in history equals the number of __iterN keys
  // already stored for that step. This means all prior iterations are fully recorded and
  // we need a blank slate for the new attempt.
  // When the user navigates back-then-forward, the existing answer key count will be greater
  // than the history occurrence count → we preserve the answer.
  const navigateToStep = (nextIndex, nextStepId) => {
    if (!prefilledSteps.has(nextStepId)) {
      // Use answerHistory (same pattern as AccountClassification) to detect a genuinely new
      // loop iteration: history occurrences >= stored iterations means all prior answers are
      // recorded and we need a blank slate. Back-then-forward leaves answerHistory count
      // GREATER than history occurrences, so no clear happens.
      const historyOccurrences = history.filter(id => id === nextStepId).length;
      const storedIterations = (answerHistory[nextStepId] || []).length;
      const isNewLoopIteration = historyOccurrences >= storedIterations && storedIterations > 0;

      if (isNewLoopIteration) {
        // Clear all __iterN keys for this step so the input renders blank
        setAnswers(prev => {
          const updated = { ...prev };
          const keysToRemove = Object.keys(updated).filter(
            k => k === nextStepId || k.startsWith(`${nextStepId}__iter`)
          );
          keysToRemove.forEach(k => { delete updated[k]; });
          return updated;
        });
      }
    }
    // Before rendering the destination step, apply date_difference prefill.
    // Compute result using current answers snapshot, then apply both state updates
    // directly (not inside a functional updater) to avoid side-effect-in-updater issues.
    const destStep = workflow.steps[nextIndex];
    // Support prefill_config at step level OR nested under mapped_field
    const destPrefillCfg = destStep?.prefill_config || destStep?.mapped_field?.prefill_config;
    if (
      destStep?.question_type === 'yes_no' &&
      destPrefillCfg?.prefill_type === 'date_difference'
    ) {
      const destMappedField = destStep?.mapped_field;
      // Compute result eagerly from current answers snapshot
      const prefillResult = evaluateDateDifference(destPrefillCfg, answers);
      if (prefillResult !== null) {
        setAnswers(prev => ({ ...prev, [destStep.step_id]: prefillResult }));
        if (destMappedField?.read_only !== false) {
          setPrefilledSteps(ps => new Set([...ps, destStep.step_id]));
        }
      }
    }

    setCurrentStepIndex(nextIndex);
  };

  const handleBack = () => {
    if (history.length > 0) {
      // Get the actual previous step from history
      const previousStepId = history[history.length - 1];
      const previousStepIndex = workflow.steps.findIndex(s => s.step_id === previousStepId);
      
      if (previousStepIndex !== -1) {
        setCurrentStepIndex(previousStepIndex);
      }
      
      // Remove the last step from history
      setHistory(prev => prev.slice(0, -1));
    }
  };

  const getFieldValue = (fieldPath, allAnswers) => {
    return getFieldValueUtil(fieldPath, allAnswers, initialData, workflow);
  };

  const evaluateSingleCondition = async (condition, allAnswers) => {
    return await evalCondition(condition, getFieldValue, allAnswers);
  };

  const evaluateConditionalLogic = async (logic, currentAnswer, allAnswers) => {
    return await evalConditionalLogic(logic, currentAnswer, allAnswers, getFieldValue, workflow);
  };

  // Resolves an action's target + value, and runs its DB write (without the interim
  // refresh/setState — callers batch that once after all actions settle).
  const runPostCompletionAction = async (action, index) => {
    try {
      let targetEntityId = null;
      const targetEntityType = action.target_entity_type;

      if (targetEntityType === "Account") {
        targetEntityId = accountId || initialData?.account?.id || null;
      } else if (targetEntityType === "Entity") {
        targetEntityId = entityId || initialData?.entity?.id || null;
      } else if (targetEntityType === "ControllingPerson") {
        const cpInputStep = workflow.steps.find(s => s.question_type === 'controlling_person_input');
        const cpAnswer = cpInputStep ? answers[cpInputStep.step_id] : null;
        if (cpAnswer?.savedPersons?.length > 0) {
          targetEntityId = cpAnswer.savedPersons[cpAnswer.savedPersons.length - 1].id;
        } else {
          targetEntityId = initialData?.controllingPersonId || initialData?.controlling_person?.id || null;
        }
      }

      if (!targetEntityId || !targetEntityType) {
        console.error(`Post-completion action ${index + 1} skipped: no valid target entity (${targetEntityType})`);
        return;
      }

      let valueToUpdate = null;
      if (action.value_source === "static_value") {
        valueToUpdate = action.value;
        if (valueToUpdate === 'true') valueToUpdate = true;
        else if (valueToUpdate === 'false') valueToUpdate = false;
      } else if (action.value_source === "from_step_answer") {
        const sourceStepId = action.value;
        const allKeys = Object.keys(answers);
        const matchingKeys = allKeys.filter(k => k === sourceStepId || k.startsWith(`${sourceStepId}__iter`));
        const latestKey = matchingKeys.length > 0 ? matchingKeys[matchingKeys.length - 1] : sourceStepId;
        valueToUpdate = answers[latestKey];
        if (valueToUpdate === 'YES') valueToUpdate = true;
        if (valueToUpdate === 'NO') valueToUpdate = false;
      } else if (action.value_source === "from_workflow_outcome") {
        const resultStep = workflow.steps.find(s => s.question_type === 'result');
        valueToUpdate = resultStep?.result_description || action.value;
      }

      if (action.condition) {
        const fieldValue = answers[action.condition.field];
        const conditionValue = action.condition.value;
        let conditionMet = false;
        switch (action.condition.operator) {
          case '=': conditionMet = fieldValue === conditionValue; break;
          case '!=': conditionMet = fieldValue !== conditionValue; break;
          case 'contains': conditionMet = String(fieldValue || '').includes(String(conditionValue)); break;
          case 'in': conditionMet = String(conditionValue).split(',').map(v => v.trim()).includes(String(fieldValue)); break;
          case 'not_in': conditionMet = !String(conditionValue).split(',').map(v => v.trim()).includes(String(fieldValue)); break;
          default: conditionMet = false;
        }
        if (!conditionMet) return;
      }

      const updateData = { [action.field_to_update]: valueToUpdate };

      if (targetEntityType === "Account") {
        await base44.entities.Account.update(targetEntityId, updateData);
        return { type: "Account", id: targetEntityId };
      } else if (targetEntityType === "Entity") {
        await base44.entities.Entity.update(targetEntityId, updateData);
        return { type: "Entity", id: targetEntityId };
      } else if (targetEntityType === "ControllingPerson") {
        await base44.entities.ControllingPerson.update(targetEntityId, updateData);
        const syncAccountId = accountId || initialData?.account?.id || initialData?.controlling_person?.account_id;
        if (syncAccountId) {
          try {
            // Sequential dependency: sync must run after the ControllingPerson write above.
            await base44.functions.invoke('syncAccountControllingPersons', { accountId: syncAccountId });
          } catch (syncError) {
            console.error(`Account sync failed for ControllingPerson action ${index + 1}:`, syncError);
          }
          return { type: "Account", id: syncAccountId };
        }
        return null;
      }
    } catch (error) {
      console.error(`Post-completion action ${index + 1} failed:`, error);
      return null;
    }
  };

  const executePostCompletionActions = async (actions) => {
    if (!actions || actions.length === 0) return;

    const isCpWorkflow = workflow.workflow_type === "controlling_person_classification";
    const cpAccountId = accountId || initialData?.account?.id || initialData?.controlling_person?.account_id;

    // For CP-related Work in Progress accounts, the shared sync owns the Account status/reason,
    // so direct account-level status writes from this workflow are skipped (no race/override).
    let actionsToRun = actions;
    if (isCpWorkflow && cpAccountId) {
      const [freshAccount] = await base44.entities.Account.filter({ id: cpAccountId });
      const isCpWip =
        freshAccount?.reportability_status === "work_in_progress" &&
        /controlling person/i.test(freshAccount?.reportability_reason || "") &&
        !/dorman/i.test(freshAccount?.reportability_reason || "");
      if (isCpWip) {
        actionsToRun = actions.filter(a => !(
          a.target_entity_type === "Account" &&
          ["reportability_status", "reportability_reason"].includes(a.field_to_update)
        ));
      }
    }

    // Independent actions run in parallel; each returns which record it touched
    // so we can do a single consolidated refresh afterwards.
    const results = await Promise.all(actionsToRun.map((action, i) => runPostCompletionAction(action, i)));

    // Final sequential sync after all CP writes have settled.
    if (isCpWorkflow && cpAccountId) {
      try {
        await base44.functions.invoke('syncAccountControllingPersons', { accountId: cpAccountId });
      } catch (syncError) {
        console.error("Final account sync failed after CP classification:", syncError);
      }
      results.push({ type: "Account", id: cpAccountId });
    }

    const touchedAccountId = results.find(r => r?.type === "Account")?.id;
    const touchedEntityId = results.find(r => r?.type === "Entity")?.id;

    if (touchedAccountId) {
      const updatedAccounts = await base44.entities.Account.filter({ id: touchedAccountId });
      if (updatedAccounts[0]) setMappedEntityData(updatedAccounts[0]);
    } else if (touchedEntityId) {
      const updatedEntities = await base44.entities.Entity.filter({ id: touchedEntityId });
      if (updatedEntities[0]) setMappedEntityData(updatedEntities[0]);
    }
  };

  const isActionNode = (step) => {
    if (!step) return false;

    // Input types with default_next_step are NOT action nodes (they have a next step to go to)
    const inputTypes = ["text_input", "number_input", "date_input", "file_upload", "multi_field_input", "address_input", "beneficiary_input", "controlling_person_input"];
    if (inputTypes.includes(step.question_type)) {
      if (step.default_next_step) {
        return false;
      }
      return false;
    }

    // Check for condition groups
    if (step.conditional_logic?.condition_groups?.length > 0) {
      return false;
    }

    // Check for routing groups
    if (step.conditional_logic?.multi_choice_routing_groups?.length > 0) {
      return false;
    }

    // Check for selection count branching
    if (step.question_type === "multiple_choice") {
      if (step.conditional_logic?.selection_count_next_step || step.conditional_logic?.selection_count_else_step) {
        return false;
      }
    }

    // Check for option-based branching
    if (!step.options || step.options.length === 0) {
      return true;
    }

    const hasOptionNextSteps = step.options.some(opt => opt.next_step);
    return !hasOptionNextSteps;
  };

  const handleComplete = async () => {
    setLoading(true);
    
      const allStepsInPath = completedPath.length > 0 ? completedPath : [...history, currentStep.step_id];

    // Collect all applicable post-completion actions across every step in the path,
    // then execute them together in one parallelized batch instead of per-step sequential calls.
    const allActionsToExecute = [];
    for (const stepId of allStepsInPath) {
      const step = workflow.steps.find(s => s.step_id === stepId);
      if (step?.post_completion_actions && step.post_completion_actions.length > 0) {
        const isResultStep = step.question_type === "result" || stepId === currentStep.step_id;
        const actionsToExecute = step.post_completion_actions.filter(action => {
          if (action.execution_timing === "after_workflow") return true;
          if (action.execution_timing === "after_step" && isResultStep && stepId === currentStep.step_id) return true;
          return false;
        });
        allActionsToExecute.push(...actionsToExecute);
      }
    }
    if (allActionsToExecute.length > 0) {
      await executePostCompletionActions(allActionsToExecute);
    }

    const completionData = Object.entries(answers).map(([stepKey, answer]) => {
      const stepId = stepKey.includes('__iter') ? stepKey.split('__iter')[0] : stepKey;
      const step = workflow.steps.find(s => s.step_id === stepId);
      return {
        step_id: stepId,
        step_title: step?.step_title,
        answer: answer,
        result_status: step?.result_status,
        result_description: step?.result_description
      };
    });

    const updates = {};
    for (const [stepKey, answer] of Object.entries(answers)) {
      // Strip the iteration suffix to get the base stepId
      const stepId = stepKey.includes('__iter') ? stepKey.split('__iter')[0] : stepKey;
      const step = workflow.steps.find(s => s.step_id === stepId);
      // Derived answers (e.g. "balance < USD 1,000,000") live only in workflow answers —
      // never write them back to their numeric source field.
      if (isDerivedAnswerStep(step)) continue;
      if (step?.mapped_field && step.mapped_field.entity_type === mappedEntityType && step.mapped_field.field_name) {
        const fieldName = step.mapped_field.field_name;

        // In controlling-person classification, these Account fields are
        // sources for prefilled answers, not destinations for workflow answers.
        if (
          workflow.workflow_type === "controlling_person_classification" &&
          mappedEntityType === "Account" &&
          ["year_end_cash_value", "is_pre_existing"].includes(fieldName)
        ) {
          continue;
        }

        let valueToUpdate = answer;

        if (step.question_type === 'yes_no') {
          valueToUpdate = (answer === 'YES');
        } else if (step.question_type === 'number_input') {
          valueToUpdate = Number(answer);
        } else if (step.question_type === 'date_input' && answer) {
          valueToUpdate = answer.includes('T') ? answer.split('T')[0] : answer;
        } else if (step.question_type === 'file_upload') {
          valueToUpdate = answer.files || [];
        }

        updates[fieldName] = valueToUpdate;
      }
    }

    // --- FI TYPE → Account.type_of_financial_institution propagation ---
    // After all other updates, if this is an account workflow and any completed step
    // was the "Select potential type of Financial Institution" step (mapped_field.field_name === 'fi_type'
    // on an Entity, or a step whose answer value matches known FI type enum values),
    // propagate the selected value to Account.type_of_financial_institution.
    const FI_TYPE_VALUE_MAP = {
      'depository_institution': 'depository_institution',
      'custodial_institution': 'custodial_institution',
      'type_a': 'investment_entity_type_a',
      'type_b': 'investment_entity_type_b',
      'investment_entity_type_a': 'investment_entity_type_a',
      'investment_entity_type_b': 'investment_entity_type_b',
      'specified_insurance_company': 'specified_insurance_company',
    };

    if (accountId) {
      // Find any step in the completed path whose mapped_field.field_name is 'fi_type' or 'type_of_financial_institution'
      for (const stepId of allStepsInPath) {
        const step = workflow.steps.find(s => s.step_id === stepId);
        if (!step) continue;
        const isFiTypeStep = step.mapped_field?.field_name === 'fi_type' || step.mapped_field?.field_name === 'type_of_financial_institution';
        if (isFiTypeStep) {
          // Resolve the answer for this step (iteration-aware)
          const allKeys = Object.keys(answers);
          const matchingKeys = allKeys.filter(k => k === stepId || k.startsWith(`${stepId}__iter`));
          const latestKey = matchingKeys.length > 0 ? matchingKeys[matchingKeys.length - 1] : stepId;
          const rawAnswer = answers[latestKey];

          if (rawAnswer && rawAnswer !== 'none') {
            const mappedFiType = FI_TYPE_VALUE_MAP[rawAnswer] || rawAnswer;
            updates['type_of_financial_institution'] = mappedFiType;
          }
          break; // Only process the first matching step
        }
      }
    }
    // --- End FI type propagation ---

    try {
      if (Object.keys(updates).length > 0 && mappedEntityType && mappedEntityId) {
        if (mappedEntityType === "Account") {
          await base44.entities.Account.update(mappedEntityId, updates);
        } else if (mappedEntityType === "Entity") {
          await base44.entities.Entity.update(mappedEntityId, updates);
        }
      }
      onComplete(completionData);
    } catch (error) {
      console.error("Error updating mapped entity fields:", error);
      alert("Workflow completed, but failed to update mapped fields: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  const renderQuestionInput = () => {
    const answer = answers[getAnswerKey(currentStep.step_id)];
    const isLocked = prefilledSteps.has(currentStep.step_id);

    switch (currentStep.question_type) {
      case 'yes_no':
        const yesNoOptions = currentStep.options || [
          { value: "YES", label: "Yes" },
          { value: "NO", label: "No" }
        ];

        return (
          <div className="space-y-3">
            {isLocked && (
              <div className="flex items-center gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <Lock className="w-3.5 h-3.5 flex-shrink-0" />
                <span>This answer was automatically determined from your account data and cannot be changed.</span>
              </div>
            )}
            <RadioGroup 
              value={answer} 
              onValueChange={isLocked ? undefined : (value) => handleAnswer(currentStep.step_id, value)}
            >
              {yesNoOptions.map((option) => (
                <div 
                  key={option.value}
                  className={`flex items-center space-x-3 p-4 rounded-lg border-2 transition-all ${
                    isLocked
                      ? option.value === answer
                        ? 'border-indigo-300 bg-indigo-50/70 cursor-not-allowed opacity-90'
                        : 'border-slate-200 bg-slate-50 cursor-not-allowed opacity-40'
                      : 'border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50 cursor-pointer'
                  }`}
                  onClick={isLocked ? undefined : () => handleAnswer(currentStep.step_id, option.value)}
                >
                  <RadioGroupItem value={option.value} id={option.value} disabled={isLocked} />
                  <Label 
                    htmlFor={option.value}
                    className={`flex-1 font-medium text-slate-900 ${isLocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    {option.label}
                  </Label>
                  {option.value === answer && (
                    isLocked
                      ? <Lock className="w-4 h-4 text-indigo-400" />
                      : <CheckCircle2 className="w-5 h-5 text-indigo-600" />
                  )}
                </div>
              ))}
            </RadioGroup>
          </div>
        );

      case 'single_choice':
        return (
          <div className="space-y-4">
            {isLocked && (
              <div className="flex items-center gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <Lock className="w-3.5 h-3.5 flex-shrink-0" />
                <span>This answer was automatically determined from your account data and cannot be changed.</span>
              </div>
            )}
            <Select
              disabled={isLocked}
              value={answer}
              onValueChange={isLocked ? undefined : (value) => handleAnswer(currentStep.step_id, value)}
            >
              <SelectTrigger className={`w-full h-12 ${isLocked ? 'cursor-not-allowed opacity-70 bg-slate-50' : ''}`}>
                <SelectValue placeholder="Select an option..." />
              </SelectTrigger>
              <SelectContent>
                {currentStep.options?.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );

      case 'multiple_choice':
        const selectedOptions = answer ? (Array.isArray(answer) ? answer : answer.split(',').filter(Boolean)) : [];
        

        return (
          <div className="space-y-3">
            {currentStep.options?.map((option, index) => {
              const isSelected = selectedOptions.includes(option.value);
              
              return (
                <div 
                  key={option.value}
                  className={`flex items-center space-x-3 p-4 rounded-lg border-2 transition-all cursor-pointer ${
                    isSelected
                      ? 'border-indigo-400 bg-indigo-50'
                      : 'border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50'
                  }`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    
                    const newValues = toggleMultiChoiceValue(selectedOptions, option, currentStep.options);

                    handleAnswer(currentStep.step_id, newValues);
                  }}
                >
                  <Checkbox 
                    checked={isSelected}
                    onCheckedChange={() => {}}
                  />
                  <span className="flex-1 cursor-pointer font-medium text-slate-900">
                    {option.label}
                  </span>
                  {isSelected && (
                    <CheckCircle2 className="w-5 h-5 text-indigo-600" />
                  )}
                </div>
              );
            })}
            {selectedOptions.length > 0 && (
              <p className="text-sm text-slate-600 mt-2">
                {selectedOptions.length} option(s) selected
              </p>
            )}
          </div>
        );

      case 'text_input':
        return (
          <Input
            value={answer || ""}
            onChange={(e) => handleAnswer(currentStep.step_id, e.target.value)}
            placeholder={currentStep.help_text || "Enter your answer..."}
          />
        );

      case 'textarea':
        return (
          <Textarea
            value={answer || ""}
            onChange={(e) => handleAnswer(currentStep.step_id, e.target.value)}
            placeholder={currentStep.help_text || "Enter your answer..."}
            rows={4}
          />
        );

      case 'number_input':
        return (
          <Input
            type="number"
            value={answer || ""}
            onChange={(e) => handleAnswer(currentStep.step_id, e.target.value)}
            placeholder={currentStep.help_text || "Enter a number..."}
          />
        );

      case 'date_input':
        let dateValue = '';
        if (answer) {
          if (typeof answer === 'string') {
            dateValue = answer.includes('T') ? answer.split('T')[0] : answer;
          }
        }
        
        return (
          <DateInput
            key={`${currentStep.step_id}-${dateValue}`}
            value={dateValue}
            max={new Date().toISOString().split('T')[0]}
            onChange={(iso) => handleAnswer(currentStep.step_id, iso || "")}
          />
        );

      case 'file_upload':
        const fileConfig = currentStep.file_upload_config || {};
        const requireDateReceived = fileConfig.require_date_received || false;
        
        // Answer structure: { files: [], date_received: "" }
        const fileAnswer = answer || { files: [], date_received: "" };
        const uploadedFiles = fileAnswer.files || [];
        const dateReceived = fileAnswer.date_received || "";
        const isUploading = uploadingFiles[currentStep.step_id];
        const isDragging = dragActive[currentStep.step_id];

        const handleFileChange = async (files) => {
          if (!files || files.length === 0) return;

          setUploadingFiles(prev => ({ ...prev, [currentStep.step_id]: true }));

          try {
            const uploadPromises = Array.from(files).map(async (file) => {
              const { file_url } = await base44.integrations.Core.UploadFile({ file });
              return {
                name: file.name,
                url: file_url,
                size: file.size,
                type: file.type
              };
            });

            const newFiles = await Promise.all(uploadPromises);
            const currentFiles = Array.isArray(fileAnswer.files) ? fileAnswer.files : [];
            handleAnswer(currentStep.step_id, { 
              ...fileAnswer,
              files: [...currentFiles, ...newFiles]
            });
          } catch (error) {
            console.error("File upload error:", error);
            alert("Failed to upload file(s). Please try again.");
          } finally {
            setUploadingFiles(prev => ({ ...prev, [currentStep.step_id]: false }));
          }
        };

        const handleDrag = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.type === "dragenter" || e.type === "dragover") {
            setDragActive(prev => ({ ...prev, [currentStep.step_id]: true }));
          } else if (e.type === "dragleave") {
            setDragActive(prev => ({ ...prev, [currentStep.step_id]: false }));
          }
        };

        const handleDrop = (e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(prev => ({ ...prev, [currentStep.step_id]: false }));
          
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleFileChange(e.dataTransfer.files);
          }
        };

        const removeFile = (index) => {
          const currentFiles = Array.isArray(fileAnswer.files) ? fileAnswer.files : [];
          const newFiles = currentFiles.filter((_, i) => i !== index);
          handleAnswer(currentStep.step_id, {
            ...fileAnswer,
            files: newFiles
          });
        };

        const handleDateReceivedChange = (date) => {
          handleAnswer(currentStep.step_id, {
            ...fileAnswer,
            date_received: date
          });
        };

        return (
          <div className="space-y-4">
            <div
              className={`border-2 border-dashed rounded-lg p-8 text-center transition-all ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50'
                  : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50'
              }`}
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
            >
              <input
                type="file"
                id={`file-upload-${currentStep.step_id}`}
                className="hidden"
                onChange={(e) => handleFileChange(e.target.files)}
                multiple
                disabled={isUploading}
              />
              
              <Upload className={`w-12 h-12 mx-auto mb-4 ${isDragging ? 'text-indigo-600' : 'text-slate-400'}`} />
              
              {isUploading ? (
                <div className="space-y-2">
                  <Loader2 className="w-8 h-8 mx-auto animate-spin text-indigo-600" />
                  <p className="text-sm font-medium text-slate-700">Uploading files...</p>
                </div>
              ) : (
                <>
                  <p className="text-sm font-medium text-slate-700 mb-2">
                    {isDragging ? 'Drop files here' : 'Drag and drop files here'}
                  </p>
                  <p className="text-xs text-slate-500 mb-4">or</p>
                  <label
                    htmlFor={`file-upload-${currentStep.step_id}`}
                    className="inline-flex items-center px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 cursor-pointer transition-colors"
                  >
                    <Upload className="w-4 h-4 mr-2" />
                    Choose Files
                  </label>
                </>
              )}
            </div>

            {uploadedFiles.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-slate-700">
                  Uploaded Files ({uploadedFiles.length})
                </p>
                {uploadedFiles.map((file, index) => (
                  <div
                    key={index}
                    className="flex items-center justify-between p-3 bg-slate-50 rounded-lg border border-slate-200"
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <FileCheck className="w-5 h-5 text-green-600 flex-shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">{file.name}</p>
                        {file.size && (
                          <p className="text-xs text-slate-500">
                            {(file.size / 1024).toFixed(1)} KB
                          </p>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeFile(index)}
                      className="text-red-600 hover:text-red-700 hover:bg-red-50"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            {requireDateReceived && (
              <div className="mt-4">
                <Label className="text-sm font-medium text-slate-700 flex items-center gap-2">
                  <Calendar className="w-4 h-4" />
                  Date Received
                  <span className="text-red-600">*</span>
                </Label>
                {(() => {
                  const reqDate = resolveRequestedDate(workflow.steps, answers, null, mappedEntityData);
                  const today = new Date().toISOString().split('T')[0];
                  const { error: dateError } = validateDateReceived(dateReceived, reqDate);
                  return (
                    <>
                      <DateInput
                        value={dateReceived}
                        max={today}
                        min={reqDate || undefined}
                        onChange={(iso) => handleDateReceivedChange(iso || "")}
                        className={`mt-1.5 ${dateError ? 'border-red-400 focus-visible:ring-red-400' : ''}`}
                      />
                      {reqDate && (
                        <p className="text-xs text-slate-500 mt-1">
                          Self-certification was requested on: <strong>{toDisplayDate(reqDate)}</strong>
                        </p>
                      )}
                      {dateError && (
                        <Alert className="mt-2 bg-red-50 border-red-200 py-2">
                          <AlertCircle className="w-4 h-4 text-red-600" />
                          <AlertDescription className="text-xs text-red-700">{dateError}</AlertDescription>
                        </Alert>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        );

      case 'address_input':
        const addressData = answer || {
          street: "",
          city: "",
          state: "",
          postal_code: "",
          country: "",
          tax_residence_country: "",
          tin: ""
        };

        const handleAddressChange = (field, value) => {
          handleAnswer(currentStep.step_id, {
            ...addressData,
            [field]: value
          });
        };

        const uploadedDocument = (() => {
          for (const [stepId, answerValue] of Object.entries(answers)) {
            const step = workflow.steps.find(s => s.step_id === stepId);
            if (step?.question_type === 'file_upload') {
              const files = answerValue?.files || answerValue; // Handle both new and old format
              if (Array.isArray(files) && files.length > 0) {
                return files[0]; // Get the first uploaded file
              }
            }
          }
          return null;
        })();

        const isImage = uploadedDocument?.type?.startsWith('image/');
        const isPDF = uploadedDocument?.type === 'application/pdf' || uploadedDocument?.url?.endsWith('.pdf');

        return (
          <div className="space-y-4">
            {uploadedDocument && (
              <Card className="bg-blue-50 border-blue-200">
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <FileCheck className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1 space-y-3">
                      <div>
                        <p className="text-sm font-semibold text-blue-900 mb-1">Self-Certification Document</p>
                        <p className="text-xs text-blue-700">{uploadedDocument.name}</p>
                      </div>
                      
                      {isImage && (
                        <div className="border-2 border-blue-300 rounded-lg overflow-hidden bg-white">
                          <img 
                            src={uploadedDocument.url} 
                            alt="Self-certification document" 
                            className="w-full h-auto max-h-96 object-contain"
                          />
                        </div>
                      )}
                      
                      {isPDF && (
                        <div className="border-2 border-blue-300 rounded-lg overflow-hidden bg-white">
                          <iframe 
                            src={`https://docs.google.com/viewer?url=${encodeURIComponent(uploadedDocument.url)}&embedded=true`}
                            className="w-full h-96"
                            title="Self-certification document"
                          />
                        </div>
                      )}
                      
                      <a 
                        href={uploadedDocument.url} 
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 text-sm text-blue-700 hover:text-blue-900 hover:underline"
                      >
                        <FileCheck className="w-4 h-4" />
                        Open in new tab
                      </a>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            <div>
              <Label className="text-sm font-medium text-slate-700">
                Street Address <span className="text-red-600">*</span>
              </Label>
              <Input
                value={addressData.street || ""}
                onChange={(e) => handleAddressChange("street", e.target.value)}
                placeholder="123 Main Street"
                className="mt-1.5"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-sm font-medium text-slate-700">
                  City <span className="text-red-600">*</span>
                </Label>
                <Input
                  value={addressData.city || ""}
                  onChange={(e) => handleAddressChange("city", e.target.value)}
                  placeholder="City"
                  className="mt-1.5"
                />
              </div>

              <div>
                <Label className="text-sm font-medium text-slate-700">
                  State/Province <span className="text-red-600">*</span>
                </Label>
                <Input
                  value={addressData.state || ""}
                  onChange={(e) => handleAddressChange("state", e.target.value)}
                  placeholder="State/Province"
                  className="mt-1.5"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-sm font-medium text-slate-700">
                  Postal Code <span className="text-red-600">*</span>
                </Label>
                <Input
                  value={addressData.postal_code || ""}
                  onChange={(e) => handleAddressChange("postal_code", e.target.value)}
                  placeholder="Postal Code"
                  className="mt-1.5"
                />
              </div>

              <div>
                <Label className="text-sm font-medium text-slate-700">
                  Country <span className="text-red-600">*</span>
                </Label>
                <div className="mt-1.5">
                  <CountrySelect
                    value={addressData.country || ""}
                    onValueChange={(value) => handleAddressChange("country", value)}
                    placeholder="Select country..."
                  />
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 mt-2 grid grid-cols-2 gap-4">
              <div>
                <Label className="text-sm font-medium text-slate-700">
                  Country of Tax Residence <span className="text-red-600">*</span>
                </Label>
                <div className="mt-1.5">
                  <CountrySelect
                    value={addressData.tax_residence_country || ""}
                    onValueChange={(value) => handleAddressChange("tax_residence_country", value)}
                    placeholder="Select country..."
                  />
                </div>
              </div>
              <div>
                <Label className="text-sm font-medium text-slate-700">
                  Tax Identification Number (TIN)
                </Label>
                <Input
                  value={addressData.tin || ""}
                  onChange={(e) => handleAddressChange("tin", e.target.value)}
                  placeholder="Enter TIN"
                  className="mt-1.5"
                />
              </div>
            </div>
          </div>
        );

      case 'beneficiary_input':
        return (
          <BeneficiaryInputRenderer
            account={mappedEntityData}
            tenant={{ id: mappedEntityData?.tenant_id }}
            initialBeneficiaries={answer?.draftBeneficiaries}
            savedBeneficiaries={answer?.savedBeneficiaries}
            onBeneficiariesChange={(beneficiaries) => {
              handleAnswer(currentStep.step_id, { 
                ...answer,
                draftBeneficiaries: beneficiaries 
              });
            }}
            onBeneficiariesAdded={async (savedBeneficiaries) => {
              handleAnswer(currentStep.step_id, { 
                ...answer,
                savedBeneficiaries: savedBeneficiaries,
                draftBeneficiaries: savedBeneficiaries
              });
              
              // Update account beneficiaries count
              if (accountId) {
                try {
                  await base44.entities.Account.update(accountId, {
                    beneficiaries_count: savedBeneficiaries.length
                  });
                  const updatedAccounts = await base44.entities.Account.filter({ id: accountId });
                  if (updatedAccounts[0]) {
                    setMappedEntityData(updatedAccounts[0]);
                  }
                } catch (error) {
                  console.error("Error updating beneficiaries count:", error);
                }
              }
            }}
          />
        );

      case 'controlling_person_input':
        return (
          <ControllingPersonInputRenderer
            account={mappedEntityData}
            initialPersons={answer?.draftPersons}
            savedPersons={answer?.savedPersons}
            onPersonsChange={(persons) => {
              handleAnswer(currentStep.step_id, { 
                ...answer,
                draftPersons: persons 
              });
            }}
            onControllingPersonsAdded={async (savedPersons) => {
              handleAnswer(currentStep.step_id, { 
                ...answer,
                savedPersons: savedPersons,
                draftPersons: savedPersons
              });
              
              // Sync controlling persons count and classification status
              if (accountId) {
                try {
                  await base44.functions.invoke('syncAccountControllingPersons', { accountId: accountId });
                  const updatedAccounts = await base44.entities.Account.filter({ id: accountId });
                  if (updatedAccounts[0]) {
                    setMappedEntityData(updatedAccounts[0]);
                  }
                } catch (error) {
                  console.error("Error syncing controlling persons:", error);
                }
              }
            }}
          />
        );

      case 'multi_field_input': {
        const multiFieldAnswer = answer || {};
        const selfCertBounds = computeSelfCertDateBounds(
          currentStep,
          workflow.steps,
          answers,
          answerHistory,
          mappedEntityData,
          history.filter(id => id === currentStep.step_id).length
        );
        return (
          <MultiFieldRenderer
            fields={currentStep.multi_fields || []}
            values={multiFieldAnswer}
            onChange={(newValues) => handleAnswer(currentStep.step_id, newValues)}
            errors={validateSelfCertFieldDates(currentStep, multiFieldAnswer, selfCertBounds)}
            fieldMinDates={selfCertBounds.minDates}
          />
        );
      }

      case 'info':
        return null;

      case 'result':
        return (
          <Alert className={`${
            currentStep.result_status === 'reportable' ? 'bg-green-50 border-green-200' :
            currentStep.result_status === 'non_reportable' ? 'bg-slate-50 border-slate-200' :
            'bg-blue-50 border-blue-200'
          }`}>
            <CheckCircle2 className="w-4 h-4" />
            <AlertDescription>
              <strong>Result:</strong> {currentStep.result_description}
            </AlertDescription>
          </Alert>
        );

      default:
        return <p className="text-slate-500">Unsupported question type</p>;
    }
  };

  const canProceed = () => {
    const answer = answers[getAnswerKey(currentStep.step_id)];
    
    if (currentStep.question_type === 'info' || currentStep.question_type === 'result') return true;
    if (!currentStep.required) return true;
    if (currentStep.question_type === 'address_input') {
      if (!answer || typeof answer !== 'object') return false;
      return !!(answer.street && answer.city && answer.state && answer.postal_code && answer.country && answer.tax_residence_country);
    }
    if (currentStep.question_type === 'file_upload') {
      const fileConfig = currentStep.file_upload_config || {};
      if (!answer) return false;
      const files = answer.files || answer;
      const hasFiles = Array.isArray(files) && files.length > 0;
      if (!hasFiles) return false;
      if (fileConfig.require_date_received) {
        if (!answer.date_received || !answer.date_received.trim()) return false;
        const reqDate = resolveRequestedDate(workflow.steps, answers, null, mappedEntityData);
        const { valid } = validateDateReceived(answer.date_received, reqDate);
        return valid;
      }
      return true;
    }
    if (currentStep.question_type === 'beneficiary_input') {
      return answer?.savedBeneficiaries && answer.savedBeneficiaries.length > 0;
    }
    if (currentStep.question_type === 'controlling_person_input') {
      return answer?.savedPersons && answer.savedPersons.length > 0;
    }
    if (currentStep.question_type === 'multi_field_input') {
      if (!answer || typeof answer !== 'object') return false;
      // Reject self-certification dates that predate the account opening date,
      // even when they were typed or restored from a saved draft.
      const selfCertBounds = computeSelfCertDateBounds(
        currentStep,
        workflow.steps,
        answers,
        answerHistory,
        mappedEntityData,
        history.filter(id => id === currentStep.step_id).length
      );
      if (Object.keys(validateSelfCertFieldDates(currentStep, answer, selfCertBounds)).length > 0) {
        return false;
      }
      const requiredVisibleFields = (currentStep.multi_fields || []).filter(field => {
        if (!field.is_required) return false;
        if (!field.conditional_visibility) return true;
        const dependsOnField = field.conditional_visibility.depends_on_field;
        const requiredValue = field.conditional_visibility.required_value?.toLowerCase();
        const dependentValue = answer[dependsOnField];
        let normalizedValue = dependentValue;
        if (typeof dependentValue === 'boolean') {
          normalizedValue = dependentValue ? 'yes' : 'no';
        } else if (typeof dependentValue === 'string') {
          normalizedValue = dependentValue.toLowerCase();
        }
        return normalizedValue === requiredValue;
      });
      return requiredVisibleFields.every(field => {
        const value = answer[field.field_id];
        return value !== undefined && value !== null && value !== '';
      });
    }
    return answer !== undefined && answer !== null && answer !== '';
  };

  // Calculate dynamic step number and progress based on actual path taken (history)
  const currentStepNumber = history.length + 1;
  // Use workflow total steps for consistent progress calculation
  const totalSteps = workflow.steps.length;
  // Progress based on completed steps (history.length), not current step number
  const progress = Math.round((history.length / totalSteps) * 100);

  // Summary Screen
  if (showSummary) {
    const finalStep = workflow.steps.find(s => s.step_id === completedPath[completedPath.length - 1]) || currentStep;
    let summaryStatus = finalStep?.result_status || "pending_review";
    if (finalStep?.post_completion_actions?.length > 0) {
      const statusAction = finalStep.post_completion_actions.find(
        action => action.field_to_update === "reportability_status" || action.field_to_update === "is_reportable"
      );
      if (statusAction && statusAction.value_source === "static_value") {
        summaryStatus = statusAction.value;
      }
    }
    
    const isReportable = summaryStatus === "reportable" || summaryStatus === true;
    const isPending = summaryStatus === "pending_review";

    return (
      <div className="space-y-6">
        <div className="text-center">
          <div className={`w-20 h-20 rounded-full mx-auto mb-4 flex items-center justify-center ${
            isReportable ? 'bg-amber-100' : isPending ? 'bg-blue-100' : 'bg-green-100'
          }`}>
            {isReportable ? (
              <AlertCircle className="w-10 h-10 text-amber-600" />
            ) : isPending ? (
              <Info className="w-10 h-10 text-blue-600" />
            ) : (
              <CheckCircle2 className="w-10 h-10 text-green-600" />
            )}
          </div>
          <h2 className="text-2xl font-bold text-slate-900 mb-2">
            {isPending ? 'Work In Progress' : 'Classification Complete'}
          </h2>
          <p className="text-slate-600">
            Review your answers and confirm the classification
          </p>
        </div>

        <Card className={`border-2 ${
          isReportable ? 'bg-amber-50 border-amber-200' :
          isPending ? 'bg-blue-50 border-blue-200' :
          'bg-green-50 border-green-200'
        }`}>
          <CardHeader className="border-b border-slate-200">
            <CardTitle className="text-lg flex items-center gap-2">
              <FileCheck className="w-5 h-5" />
              Classification Result
            </CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700">Status:</span>
                <Badge className={`text-sm ${
                  isReportable ? 'bg-amber-600 text-white' :
                  isPending ? 'bg-blue-600 text-white' :
                  'bg-green-600 text-white'
                }`}>
                  {isReportable ? 'Reportable' : isPending ? 'Pending Review' : 'Non-Reportable'}
                </Badge>
              </div>
              <div className="flex items-start justify-between">
                <span className="text-sm font-medium text-slate-700">Result:</span>
                <span className="text-sm text-slate-900 text-right max-w-md">
                  {finalStep?.result_description || finalStep?.help_text || finalStep?.step_title}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-lg">
          <CardHeader className="border-b bg-slate-50">
            <CardTitle className="text-lg flex items-center gap-2">
              <FileCheck className="w-5 h-5" />
              Complete Answer Summary ({completedPath.length} steps)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            <div className="space-y-4">
              {(() => {
                const summaryOcc = {};
                return completedPath.map((stepId, idx) => {
                  const step = workflow.steps.find(s => s.step_id === stepId);
                  const prevOcc = summaryOcc[stepId] || 0;
                  const answerKey = prevOcc > 0 ? `${stepId}__iter${prevOcc}` : stepId;
                  summaryOcc[stepId] = prevOcc + 1;
                  const answer = answers[answerKey];
                  if (!step || !answer) return null;

                  let displayValue = '';
                  if (Array.isArray(answer)) {
                    const labels = answer.map(v =>
                      step.options?.find(o => o.value === v)?.label || v
                    );
                    displayValue = labels.join(', ');
                  } else if (typeof answer === 'object' && answer !== null) {
                    if (answer.files) {
                      displayValue = `${answer.files.length} file(s) uploaded`;
                    } else if (answer.savedPersons) {
                      displayValue = `${answer.savedPersons.length} controlling person(s) added`;
                    } else if (answer.savedBeneficiaries) {
                      displayValue = `${answer.savedBeneficiaries.length} beneficiary(ies) added`;
                    } else if (answer.street && answer.country) {
                      displayValue = `${answer.street}, ${answer.city}, ${answer.country}`;
                    } else {
                      displayValue = 'Data entered';
                    }
                  } else {
                    displayValue = step.options?.find(o => o.value === answer)?.label || String(answer || '');
                  }

                  return (
                    <div key={`${stepId}-${idx}`} className="flex items-start gap-4 pb-4 border-b border-slate-100 last:border-0 last:pb-0">
                      <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center flex-shrink-0 font-semibold text-sm">
                        {idx + 1}
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-medium text-slate-900 mb-1">
                          {step.step_title}
                        </p>
                        {step.question_text && (
                          <p className="text-xs text-slate-600 mb-2">{step.question_text}</p>
                        )}
                        <Badge variant="secondary" className="bg-indigo-50 text-indigo-700">
                          {displayValue}
                        </Badge>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </CardContent>
        </Card>

        <VoiceWorkflowAssistant
          currentStep={{ step_id: 'summary', question_type: 'info', step_title: 'Classification Complete', question_text: 'Review your answers and confirm the classification.' }}
          answers={answers}
          onAnswer={() => {}}
          onNext={handleComplete}
          onBack={() => setShowSummary(false)}
        />

        <div className="flex justify-between gap-3 pt-4 border-t">
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowSummary(false)}
            size="lg"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Review Answers
          </Button>
          <Button
            onClick={handleComplete}
            disabled={loading}
            size="lg"
            className="bg-indigo-600 hover:bg-indigo-700 text-white px-8"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Complete Classification
              </>
            )}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
            {workflow.workflow_name} v{workflow.version}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowAIHelper(true)}
            className="text-purple-600 hover:text-purple-700 hover:bg-purple-50"
          >
            <Sparkles className="w-4 h-4 mr-1" />
            AI Assist
          </Button>
          {flowchartEnabled && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowFlowchart(true)}
              className="text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50"
            >
              <GitBranch className="w-4 h-4 mr-1" />
              Flowchart
            </Button>
          )}
        </div>
        <div className="text-right">
          <p className="text-sm font-medium text-slate-700">
            Step {currentStepNumber}
          </p>
          <p className="text-xs text-slate-500">{progress}% Complete</p>
        </div>
      </div>

      {flowchartEnabled && (
        <Dialog open={showFlowchart} onOpenChange={setShowFlowchart}>
          <DialogContent className="max-w-6xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Flowchart: {workflow.workflow_name}</DialogTitle>
            </DialogHeader>
            <WorkflowVisualizer workflow={workflow} />
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={showAIHelper} onOpenChange={setShowAIHelper}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>AI Workflow Assistant</DialogTitle>
          </DialogHeader>
          <AIWorkflowHelper
            currentStep={currentStep}
            workflow={workflow}
            answers={answers}
            recordData={initialData}
            onSuggestedAnswer={(value) => {
              handleAnswer(currentStep.step_id, value);
            }}
          />
        </DialogContent>
      </Dialog>

      {workflow.display_workflow_introduction && (
        <Alert className="bg-blue-50 border-blue-200">
          <Info className="w-4 h-4 text-blue-600" />
          <AlertDescription>
            <div className="space-y-2">
              {workflow.workflow_introduction_text && (
                <p className="text-sm text-blue-900 font-medium">
                  {workflow.workflow_introduction_text}
                </p>
              )}
              <WorkflowIntroFields introFields={workflow.workflow_introduction_fields} mappedEntityData={mappedEntityData} />
            </div>
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <div className="w-full bg-slate-200 rounded-full h-3 overflow-hidden">
          <div 
            className="bg-gradient-to-r from-indigo-500 to-indigo-600 h-3 rounded-full transition-all duration-500 ease-out"
            style={{ width: `${Math.min(progress, 100)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>Started</span>
          <span className="font-medium text-indigo-600">{Object.keys(answers).length} questions answered</span>
          <span>Summary</span>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {history.map((stepId, idx) => {
          const step = workflow.steps.find(s => s.step_id === stepId);
          
          return (
            <React.Fragment key={stepId}>
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg border-2 transition-all bg-green-50 border-green-200">
                <div className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 bg-green-600">
                  <Check className="w-4 h-4 text-white" />
                </div>
                <span className="text-xs font-medium whitespace-nowrap text-green-700">
                  {step?.step_title?.substring(0, 15) || `Step ${idx + 1}`}
                  {step?.step_title?.length > 15 && '...'}
                </span>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 flex-shrink-0" />
            </React.Fragment>
          );
        })}
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border-2 transition-all bg-indigo-50 border-indigo-300">
          <div className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 bg-indigo-600">
            <span className="text-white text-xs font-bold">{currentStepNumber}</span>
          </div>
          <span className="text-xs font-medium whitespace-nowrap text-indigo-700">
            {currentStep?.step_title?.substring(0, 15) || `Step ${currentStepNumber}`}
            {currentStep?.step_title?.length > 15 && '...'}
          </span>
        </div>
      </div>

      <Card className="border-2 border-indigo-100 bg-gradient-to-br from-white to-indigo-50/30 shadow-lg">
        <CardContent className="p-6">
          <div className="space-y-5">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-indigo-600 to-indigo-700 flex items-center justify-center flex-shrink-0 shadow-lg">
                <span className="text-white font-bold text-lg">{currentStepNumber}</span>
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold text-slate-900 mb-3">
                  {currentStep.step_title}
                </h3>
                {currentStep.question_text && (
                  <p className="text-slate-700 mb-3 leading-relaxed">{currentStep.question_text}</p>
                )}
                {currentStep.help_text && (
                  <Alert className="bg-blue-50 border-blue-200 mb-4">
                    <Info className="w-4 h-4 text-blue-600" />
                    <AlertDescription className="text-sm text-blue-900">
                      {currentStep.help_text}
                    </AlertDescription>
                  </Alert>
                )}

              </div>
            </div>

            <div className="pl-16 space-y-4">
              {/* Voice input for workflow steps */}
              <VoiceWorkflowAssistant
                currentStep={currentStep}
                answers={answers}
                onAnswer={handleAnswer}
                onNext={handleNext}
                onBack={handleBack}
              />
              {renderQuestionInput()}
            </div>
          </div>
        </CardContent>
      </Card>

      {history.length > 0 && (
        <WorkflowRunnerPreviousAnswers
          history={history}
          answers={answers}
          workflow={workflow}
          answerHistory={answerHistory}
        />
      )}

      <div className="flex justify-between gap-3 pt-4 border-t flex-wrap">
        <Button
          type="button"
          variant="outline"
          onClick={history.length === 0 ? onCancel : handleBack}
          disabled={loading}
          size="lg"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          {history.length === 0 ? "Cancel" : "Previous"}
        </Button>

        <div className="flex gap-3">
          {onSaveAndExit && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="border-amber-300 text-amber-700 hover:bg-amber-50"
              onClick={() => onSaveAndExit({
                answers,
                history,
                answerHistory,
                currentStepIndex,
                lastStepId: currentStep?.step_id,
                workflowId: workflow?.id,
                workflowName: workflow?.workflow_name,
                lockedSteps: [...prefilledSteps],
              })}
            >
              <Save className="w-4 h-4 mr-2" />
              Save & Exit
            </Button>
          )}
          <Button
            type="button"
            onClick={handleNext}
            disabled={!canProceed() || loading}
            size="lg"
            className="bg-indigo-600 hover:bg-indigo-700 text-white px-8"
          >
            {isActionNode(currentStep) ? (
              <>
                View Summary
                <ArrowRight className="w-4 h-4 ml-2" />
              </>
            ) : (
              <>
                Next Question
                <ArrowRight className="w-4 h-4 ml-2" />
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}