const path = "/v1/projects/{projectId}/agent-profile/avatar";
const writes = [
  ["put", "commitAgentProfileAvatar"],
  ["delete", "resetAgentProfileAvatar"],
];

function successRef(operation) {
  return operation?.responses?.[200]?.content?.["application/json"]?.schema
    ?.$ref;
}

export function revertsAgentAvatar(current, incoming) {
  const approved = current.paths?.[path];
  const next = incoming.paths?.[path];
  return (
    approved?.get?.operationId === "getAgentProfileAvatar" &&
    successRef(approved.get) === "#/components/schemas/AgentProfileAvatar" &&
    next?.get === undefined &&
    writes.every(
      ([method, name]) =>
        approved[method]?.operationId === name &&
        successRef(approved[method]) ===
          "#/components/schemas/AgentProfileAvatar" &&
        next?.[method]?.operationId === name &&
        successRef(next[method]) === "#/components/schemas/AgentProfile"
    )
  );
}
