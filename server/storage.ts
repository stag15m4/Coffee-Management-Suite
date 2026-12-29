import { db } from './db';
import {
  ingredients,
  recipes,
  recipeIngredients,
  type InsertIngredient,
  type InsertRecipe,
  type InsertRecipeIngredient,
  type Ingredient,
  type Recipe,
  type RecipeIngredient,
} from '@shared/schema';
import { and, eq, sql } from 'drizzle-orm';

export interface IStorage {
  // Ingredients
  getIngredients(tenantId: string): Promise<Ingredient[]>;
  getIngredient(id: string, tenantId: string): Promise<Ingredient | undefined>;
  createIngredient(ingredient: InsertIngredient): Promise<Ingredient>;
  updateIngredient(
    id: string,
    ingredient: Partial<InsertIngredient>,
    tenantId: string
  ): Promise<Ingredient | undefined>;
  deleteIngredient(id: string, tenantId: string): Promise<void>;

  // Recipes
  getRecipes(tenantId: string): Promise<Recipe[]>;
  getRecipe(
    id: string,
    tenantId: string
  ): Promise<(Recipe & { ingredients: (RecipeIngredient & { ingredient: Ingredient })[] }) | undefined>;
  createRecipe(recipe: InsertRecipe): Promise<Recipe>;
  updateRecipe(id: string, recipe: Partial<InsertRecipe>, tenantId: string): Promise<Recipe | undefined>;
  deleteRecipe(id: string, tenantId: string): Promise<void>;

  // Recipe Ingredients
  addRecipeIngredient(recipeIngredient: InsertRecipeIngredient): Promise<RecipeIngredient>;
  deleteRecipeIngredient(id: string, tenantId: string): Promise<void>;

  // Tenants (Stripe)
  getTenant(
    tenantId: string
  ): Promise<{ id: string; stripe_customer_id: string | null; stripe_subscription_id: string | null } | null>;
  updateTenantStripeInfo(
    tenantId: string,
    info: { stripeCustomerId?: string; stripeSubscriptionId?: string; stripeSubscriptionStatus?: string }
  ): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  // Ingredients
  async getIngredients(tenantId: string): Promise<Ingredient[]> {
    return await db.select().from(ingredients).where(eq(ingredients.tenantId, tenantId));
  }

  async getIngredient(id: string, tenantId: string): Promise<Ingredient | undefined> {
    const [ingredient] = await db
      .select()
      .from(ingredients)
      .where(and(eq(ingredients.id, id), eq(ingredients.tenantId, tenantId)));
    return ingredient;
  }

  async createIngredient(insertIngredient: InsertIngredient): Promise<Ingredient> {
    const [ingredient] = await db.insert(ingredients).values(insertIngredient).returning();
    return ingredient;
  }

  async updateIngredient(
    id: string,
    updates: Partial<InsertIngredient>,
    tenantId: string
  ): Promise<Ingredient | undefined> {
    const [updated] = await db
      .update(ingredients)
      .set(updates)
      .where(and(eq(ingredients.id, id), eq(ingredients.tenantId, tenantId)))
      .returning();
    return updated;
  }

  async deleteIngredient(id: string, tenantId: string): Promise<void> {
    await db.delete(ingredients).where(and(eq(ingredients.id, id), eq(ingredients.tenantId, tenantId)));
  }

  // Recipes
  async getRecipes(tenantId: string): Promise<Recipe[]> {
    return await db.select().from(recipes).where(eq(recipes.tenantId, tenantId));
  }

  async getRecipe(
    id: string,
    tenantId: string
  ): Promise<(Recipe & { ingredients: (RecipeIngredient & { ingredient: Ingredient })[] }) | undefined> {
    const [recipe] = await db
      .select()
      .from(recipes)
      .where(and(eq(recipes.id, id), eq(recipes.tenantId, tenantId)));

    if (!recipe) return undefined;

    const items = await db.query.recipeIngredients.findMany({
      where: and(eq(recipeIngredients.recipeId, id), eq(recipeIngredients.tenantId, tenantId)),
      with: {
        ingredient: true,
      },
    });

    return { ...recipe, ingredients: items };
  }

  async createRecipe(insertRecipe: InsertRecipe): Promise<Recipe> {
    const [recipe] = await db.insert(recipes).values(insertRecipe).returning();
    return recipe;
  }

  async updateRecipe(id: string, updates: Partial<InsertRecipe>, tenantId: string): Promise<Recipe | undefined> {
    const [updated] = await db
      .update(recipes)
      .set(updates)
      .where(and(eq(recipes.id, id), eq(recipes.tenantId, tenantId)))
      .returning();
    return updated;
  }

  async deleteRecipe(id: string, tenantId: string): Promise<void> {
    await db
      .delete(recipeIngredients)
      .where(and(eq(recipeIngredients.recipeId, id), eq(recipeIngredients.tenantId, tenantId)));
    await db.delete(recipes).where(and(eq(recipes.id, id), eq(recipes.tenantId, tenantId)));
  }

  // Recipe Ingredients
  async addRecipeIngredient(insertRecipeIngredient: InsertRecipeIngredient): Promise<RecipeIngredient> {
    const [item] = await db.insert(recipeIngredients).values(insertRecipeIngredient).returning();
    return item;
  }

  async deleteRecipeIngredient(id: string, tenantId: string): Promise<void> {
    await db
      .delete(recipeIngredients)
      .where(and(eq(recipeIngredients.id, id), eq(recipeIngredients.tenantId, tenantId)));
  }

  async getTenant(
    tenantId: string
  ): Promise<{ id: string; stripe_customer_id: string | null; stripe_subscription_id: string | null } | null> {
    const result = await db.execute(
      sql`SELECT id, stripe_customer_id, stripe_subscription_id FROM tenants WHERE id = ${tenantId}`
    );
    return (result.rows[0] as any) || null;
  }

  async updateTenantStripeInfo(
    tenantId: string,
    info: { stripeCustomerId?: string; stripeSubscriptionId?: string; stripeSubscriptionStatus?: string }
  ): Promise<void> {
    if (info.stripeCustomerId) {
      await db.execute(sql`UPDATE tenants SET stripe_customer_id = ${info.stripeCustomerId} WHERE id = ${tenantId}`);
    }
    if (info.stripeSubscriptionId) {
      await db.execute(
        sql`UPDATE tenants SET stripe_subscription_id = ${info.stripeSubscriptionId} WHERE id = ${tenantId}`
      );
    }
    if (info.stripeSubscriptionStatus) {
      await db.execute(
        sql`UPDATE tenants SET stripe_subscription_status = ${info.stripeSubscriptionStatus} WHERE id = ${tenantId}`
      );
    }
  }
}

export const storage = new DatabaseStorage();
