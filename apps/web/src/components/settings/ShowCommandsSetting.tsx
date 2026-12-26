import { useSetShowCommands, useShowCommands } from "../../data/approvalStyle";
import { SaveNote, Switch } from "../ui";

/**
 * Settings, Ember: "Show commands (for developers)" (12-25). Approvals always lead with plain
 * words. Off (the default), the code is behind a small "Show the command" link; on, it is open
 * already under the words. It changes how an approval looks, never what needs one.
 */
export function ShowCommandsSetting() {
  const on = useShowCommands();
  const set = useSetShowCommands();
  const current = set.isPending ? set.variables : on;
  return (
    <div className="max-w-2xl" data-testid="show-commands">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[0.92rem] text-ink">Show commands (for developers)</p>
          <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
            When Ember asks before it acts, Hearth says in plain words what it will do, why, and
            whether it changes anything. The code is one tap away, behind &ldquo;Show the
            command&rdquo;. Turn this on to see the code straight away, under the plain words, here
            and in Systems, Logs.
          </p>
        </div>
        <Switch
          checked={current === true}
          onChange={(next) => set.mutate(next)}
          label="Show commands (for developers)"
        />
      </div>
      <SaveNote status={set.status} error={set.error} />
      <p className="text-[0.78rem] leading-relaxed text-faint">
        Either way, the same things wait for your approval, and the line about what a command
        changes is always Hearth&apos;s own reading of it, not Ember&apos;s say-so.
      </p>
    </div>
  );
}
