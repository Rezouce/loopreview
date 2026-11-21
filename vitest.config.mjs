// Les tests de la CLI et des agents enchaînent beaucoup de commandes git : 5 s par défaut ne
// suffisent pas toujours sur une machine chargée.
export default {
  test: {
    testTimeout: 30_000,
    // Un dossier temporaire par exécution, supprimé à la fin (tests/global-setup.ts).
    globalSetup: ["tests/global-setup.ts"],
  },
};
