import { useState } from 'react';
import { Form, TextInput } from '../components/fields';
import { Button, LinkButton, Message, Panel } from '../components/ui';
import { useSave } from '../data';
import { errorMessage } from '../scripts/api';
import type { ImportedRecipe } from '../scripts/recipe-model';
import { RecipeEditor } from './RecipeEditor';

/** Asks for a link, then opens the editor with what the page contains. Only the editor saves. */
export function RecipeImport() {
  const [url, setUrl] = useState('');
  const page = useSave<ImportedRecipe>('import');
  if (page.data) return <RecipeEditor imported={page.data} />;

  return (
    <Panel title="Import a recipe">
      <Form
        pending={page.isPending} className="grid gap-4 p-4"
        onSave={() => page.mutate({ path: '/recipes/import', method: 'POST', body: { url: url.trim() } })}
      >
        <TextInput
          label="Recipe link" type="url" placeholder="https://" autoComplete="off" required autoFocus value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <Message role="status">{page.isError && errorMessage(page.error)}</Message>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" disabled={page.isPending}>{page.isPending ? 'Reading the page…' : 'Find recipe'}</Button>
          <LinkButton href="#recipes/new">Enter it by hand</LinkButton>
          <LinkButton href="#recipes">Cancel</LinkButton>
        </div>
      </Form>
    </Panel>
  );
}
