import { Menu, Notice } from "obsidian";
import type { Person } from "@/persons";
import type { ProjectsRepository } from "@/repository";
import type { Team } from "@/teams";

/**
 * Fills `menu` with the project's `persons` as a members list of `team`: the members
 * ticked, a click adds or takes the person out of the team's `members`; «Новый
 * сотрудник…» at the end runs `addPerson`, which creates the person already in the team.
 * Shared by the Gantt's team row and the sprint capacity popup.
 */
export function fillTeamMembersMenu(
  menu: Menu,
  team: Team,
  persons: readonly Person[],
  repository: ProjectsRepository,
  addPerson: () => Promise<unknown>,
): void {
  for (const person of persons) {
    const member = team.memberPaths.includes(person.path);
    menu.addItem((item) =>
      item
        .setTitle(person.title)
        .setIcon("user")
        .setChecked(member)
        .onClick(() => void setTeamMember(repository, team, person.path, !member)),
    );
  }
  if (persons.length > 0) menu.addSeparator();
  menu.addItem((item) =>
    item
      .setTitle("Новый сотрудник…")
      .setIcon("user-plus")
      .onClick(() => void addPerson()),
  );
}

/** Adds `personPath` to `team` or takes them out, reporting a failed write. */
export async function setTeamMember(
  repository: ProjectsRepository,
  team: Team,
  personPath: string,
  member: boolean,
): Promise<void> {
  try {
    await repository.setTeamMember(team.path, personPath, member);
  } catch (error) {
    console.error("Axonite Projects: не удалось изменить состав команды", error);
    new Notice("Axonite Projects: не удалось изменить состав команды. Подробности в консоли.");
  }
}
