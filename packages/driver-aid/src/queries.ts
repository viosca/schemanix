export const USER_QUERY = `
  query UserContextGetUser {
    user {
      id
      publicId
      username
      email
      firebaseUid
      createdAt
      publishedCreationsCount
      settings
      continueAdventure {
        shortId
        title
      }
    }
  }
`;

export const SEARCH_CONTENT_QUERY = `
  query SearchMyContent($input: SearchInput!) {
    search(input: $input) {
      total
      hasMore
      items {
        id
        shortId
        title
        description
        contentType
        createdAt
        updatedAt
        editedAt
        deletedAt
        published
        tags
        actionCount
      }
    }
  }
`;

export const GET_ADVENTURE_QUERY = `
  query GetGameplayAdventure($shortId: String) {
    adventure(shortId: $shortId) {
      id
      publicId
      shortId
      scenarioId
      title
      description
      createdAt
      editedAt
      deletedAt
      tags
      actionCount
      gameState
      memory
      authorsNote
      instructions
      thirdPerson
      storyCardCount
      storyCards {
        id
        title
        type
        keys
        value
        description
        isPinned
        useForCharacterCreation
        updatedAt
      }
      actionWindow {
        id
        type
        text
      }
    }
  }
`;

export const GET_ADVENTURE_SCRIPTS_QUERY = `
  query GetAdventureScripts($adventureShortId: String!) {
    adventureScripts(adventureShortId: $adventureShortId) {
      id
      shortId
      title
      enabled
      builtIn
    }
  }
`;

export const GET_SCENARIO_QUERY = `
  query GetScenarioDetails($shortId: String, $viewPublished: Boolean) {
    scenario(shortId: $shortId) {
      id
      shortId
      title
      description
      published
      isPublishedSnapshot
      createdAt
      updatedAt
      deletedAt
      tags
      state(viewPublished: $viewPublished) {
        prompt
        plotEssentials
        authorsNote
        instructions
        storySummary
        storyCards {
          id
          title
          type
          keys
          value
          description
          isPinned
          useForCharacterCreation
          updatedAt
        }
        scripts {
          sharedLibrary
          onInput
          onModelContext
          onOutput
        }
      }
    }
  }
`;
