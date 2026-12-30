package nutrition

import io.ktor.http.*
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import java.math.BigDecimal
import java.text.Normalizer

internal object StoreSections : Table("store_sections") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val name = varchar("name", 120)
    val canonicalName = text("canonical_name")
    override val primaryKey = PrimaryKey(id)
}

internal object Ingredients : Table("ingredients") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val name = varchar("name", 120)
    val canonicalName = text("canonical_name")
    val sectionId = optReference("section_id", StoreSections.id)
    override val primaryKey = PrimaryKey(id)
}

internal object Recipes : Table("recipes") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val name = varchar("name", 120)
    val basePortions = integer("base_portions")
    val version = long("version").default(1)
    override val primaryKey = PrimaryKey(id)
}

private object RecipeIngredients : Table("recipe_ingredients") {
    val householdId = reference("household_id", Households.id)
    val recipeId = reference("recipe_id", Recipes.id)
    val position = integer("position")
    val ingredientId = reference("ingredient_id", Ingredients.id)
    val quantity = decimal("quantity", 15, 6)
    val unit = enumerationByName<IngredientUnit>("unit", 5)
    override val primaryKey = PrimaryKey(recipeId, position)
}

private object RecipeSteps : Table("recipe_steps") {
    val recipeId = reference("recipe_id", Recipes.id)
    val position = integer("position")
    val instruction = varchar("instruction", 4000)
    override val primaryKey = PrimaryKey(recipeId, position)
}

@Serializable
internal enum class IngredientUnit { COUNT, G, KG, ML, L }

@Serializable
internal data class IngredientDraft(
    val name: String,
    val quantity: String,
    val unit: IngredientUnit = IngredientUnit.COUNT,
)

@Serializable
internal data class RecipeDraft(
    val name: String,
    val basePortions: Int,
    val ingredients: List<IngredientDraft>,
    val steps: List<String> = emptyList(),
    val version: Long? = null,
) {
    fun validated(): RecipeInput {
        val recipeName = requiredName(name, "recipe")
        if (basePortions <= 0) invalid("Enter a positive whole number of portions.")
        if (ingredients.size !in 1..100) invalid("Enter between 1 and 100 ingredient lines.")
        if (steps.size > 100) invalid("Enter up to 100 preparation steps.")
        val ingredientInputs = ingredients.map {
            val displayName = requiredName(it.name, "ingredient")
            IngredientInput(displayName, catalogKey(displayName), quantityFor(it.quantity, displayName), it.unit)
        }
        val instructions = steps.map {
            val instruction = it.trim()
            if (instruction.isEmpty() || instruction.length > 4000 || '\u0000' in instruction) {
                invalid("Each preparation step must contain 1 to 4,000 characters.")
            }
            instruction
        }
        return RecipeInput(recipeName, basePortions, ingredientInputs, instructions)
    }
}

internal data class IngredientInput(
    val name: String,
    val canonicalName: String,
    val quantity: BigDecimal,
    val unit: IngredientUnit,
)

internal data class RecipeInput(
    val name: String,
    val basePortions: Int,
    val ingredients: List<IngredientInput>,
    val steps: List<String>,
)

@Serializable
private data class RecipeSummary(val id: Long, val name: String, val basePortions: Int)

@Serializable
internal data class RecipeDetail(
    val id: Long,
    val name: String,
    val basePortions: Int,
    val ingredients: List<IngredientDraft>,
    val steps: List<String>,
    val version: Long,
)

@Serializable
private data class IngredientSection(val section: String?)

/**
 * `previous` is the section that the parent saw. Without a version, it shows whether another device saved since.
 * Without a default, a request that omits a key is invalid. Only an explicit null clears the section.
 */
@Serializable
private data class SectionEdit(val section: String?, val previous: String?)

internal val quantityPattern = Regex("""[0-9]{1,9}(\.[0-9]{1,6})?""")

internal fun quantityFor(value: String, name: String): BigDecimal {
    if (!quantityPattern.matches(value)) {
        invalid("Enter a positive quantity for $name with up to six decimal places.")
    }
    return value.toBigDecimal().also {
        if (it.signum() <= 0) invalid("Enter a positive quantity for $name.")
    }
}

internal fun catalogKey(name: String) = Normalizer.normalize(name, Normalizer.Form.NFC).lowercase()

/** Finds the section with this name, or saves it. The latest spelling replaces the earlier one, so that a parent can correct it. */
internal fun sectionId(household: Long, sectionName: String): Long {
    val key = catalogKey(sectionName)
    StoreSections.upsert(StoreSections.householdId, StoreSections.canonicalName) {
        it[householdId] = household
        it[name] = sectionName
        it[canonicalName] = key
    }
    return StoreSections.select(StoreSections.id)
        .where { (StoreSections.householdId eq household) and (StoreSections.canonicalName eq key) }.single()[StoreSections.id]
}

/** Those of the [ids] that are ingredients of the household. */
internal fun existingIngredients(household: Long, ids: List<Long>): Set<Long> = Ingredients.select(Ingredients.id)
    .where { (Ingredients.householdId eq household) and (Ingredients.id inList ids) }
    .map { it[Ingredients.id] }.toSet()

/** The names of the sections that an ingredient or an added item uses. */
internal fun sectionNames(household: Long): List<String> {
    val ingredientSections = Ingredients.select(Ingredients.sectionId)
        .where { (Ingredients.householdId eq household) and Ingredients.sectionId.isNotNull() }
    return StoreSections.select(StoreSections.name)
        .where {
            (StoreSections.householdId eq household) and
                ((StoreSections.id inSubQuery ingredientSections) or (StoreSections.id inSubQuery itemSections(household)))
        }
        .map { it[StoreSections.name] }
}

private fun recipeScope(household: Long, id: Long) =
    (Recipes.householdId eq household) and (Recipes.id eq id)

internal fun recipeDetail(household: Long, id: Long): RecipeDetail {
    val recipe = Recipes.selectAll().where { recipeScope(household, id) }.singleOrNull() ?: missing("Recipe")
    val ingredients = (RecipeIngredients innerJoin Ingredients).selectAll()
        .where { (RecipeIngredients.householdId eq household) and (RecipeIngredients.recipeId eq id) }
        .orderBy(RecipeIngredients.position)
        .map {
            IngredientDraft(it[Ingredients.name], it[RecipeIngredients.quantity].stripTrailingZeros().toPlainString(),
                it[RecipeIngredients.unit])
        }
    val steps = RecipeSteps.select(RecipeSteps.instruction)
        .where { RecipeSteps.recipeId eq id }.orderBy(RecipeSteps.position)
        .map { it[RecipeSteps.instruction] }
    return RecipeDetail(id, recipe[Recipes.name], recipe[Recipes.basePortions], ingredients, steps, recipe[Recipes.version])
}

internal fun shoppingRecipes(household: Long, recipeIds: Set<Long>): Map<Long, ShoppingRecipe> {
    if (recipeIds.isEmpty()) return emptyMap()
    val ingredients = (RecipeIngredients innerJoin Ingredients leftJoin StoreSections).selectAll()
        .where { (RecipeIngredients.householdId eq household) and (RecipeIngredients.recipeId inList recipeIds) }
        .groupBy({ it[RecipeIngredients.recipeId] }, {
            ShoppingIngredient(it[Ingredients.id], it[Ingredients.name], it[RecipeIngredients.quantity], it[RecipeIngredients.unit],
                it.getOrNull(StoreSections.name))
        })
    return Recipes.select(Recipes.id, Recipes.basePortions)
        .where { (Recipes.householdId eq household) and (Recipes.id inList recipeIds) }
        .associate { it[Recipes.id] to ShoppingRecipe(it[Recipes.basePortions], ingredients[it[Recipes.id]].orEmpty()) }
}

internal fun snapshotBatchRecipe(household: Long, id: Long): BatchRecipeSnapshot {
    // Recipe writes acquire this row before replacing its ingredient lines.
    if (Recipes.select(Recipes.id).where { recipeScope(household, id) }.forUpdate().empty()) missing("Recipe")
    val recipe = recipeDetail(household, id)
    return BatchRecipeSnapshot(recipe.name, recipe.basePortions, recipe.ingredients)
}

private fun JdbcTransaction.writeRecipe(household: Long, id: Long, draft: RecipeInput): RecipeDetail {
    RecipeIngredients.deleteWhere { recipeId eq id }
    RecipeSteps.deleteWhere { recipeId eq id }
    // Resolve shared ingredients in a stable order when recipes are written concurrently.
    val ingredientIds = draft.ingredients.distinctBy { it.canonicalName }
        .sortedBy { it.canonicalName }.associate { ingredient ->
            Ingredients.insertIgnore {
                it[householdId] = household
                it[name] = ingredient.name
                it[canonicalName] = ingredient.canonicalName
            }
            val ingredientId = Ingredients.select(Ingredients.id)
                .where { (Ingredients.householdId eq household) and (Ingredients.canonicalName eq ingredient.canonicalName) }
                .single()[Ingredients.id]
            ingredient.canonicalName to ingredientId
        }
    draft.ingredients.forEachIndexed { index, ingredient ->
        RecipeIngredients.insert {
            it[householdId] = household
            it[recipeId] = id
            it[position] = index
            it[ingredientId] = ingredientIds.getValue(ingredient.canonicalName)
            it[quantity] = ingredient.quantity
            it[unit] = ingredient.unit
        }
    }
    draft.steps.forEachIndexed { index, step ->
        RecipeSteps.insert {
            it[recipeId] = id
            it[position] = index
            it[instruction] = step
        }
    }
    return recipeDetail(household, id)
}

internal fun Route.recipeRoutes(database: Database, web: WebAccess) {
    get("/ingredients") {
        val access = call.requireHousehold(database, web)
        val names = database.query {
            Ingredients.select(Ingredients.name).where { Ingredients.householdId eq access.householdId }
                .orderBy(Ingredients.canonicalName).map { it[Ingredients.name] }
        }
        call.respond(names)
    }

    put("/ingredients/{id}/section") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val edit = call.receive<SectionEdit>()
        val name = edit.section?.let { requiredName(it, "section") }
        val saved = database.query {
            lockOrder(access.householdId)
            fun nameOf(section: Long?) =
                section?.let { StoreSections.select(StoreSections.name).where { StoreSections.id eq it }.single()[StoreSections.name] }
            val scope = (Ingredients.householdId eq access.householdId) and (Ingredients.id eq id)
            val current = Ingredients.select(Ingredients.name, Ingredients.sectionId).where { scope }.forUpdate().singleOrNull() ?: missing("Ingredient")
            val previous = nameOf(current[Ingredients.sectionId])
            if (previous != edit.previous) {
                throw ApiError(HttpStatusCode.Conflict, "This section changed on another device. Reload the list.")
            }
            val section = name?.let { sectionId(access.householdId, it) }
            Ingredients.update({ scope }) { it[Ingredients.sectionId] = section }
            nameOf(section).also {
                val group = groupOf(it, current[Ingredients.name])
                if (catalogKey(group) != catalogKey(groupOf(previous, current[Ingredients.name]))) {
                    placeAtEnd(access.householdId, EntryKey(EntryKind.INGREDIENT, id), group)
                }
            }
        }
        call.respond(IngredientSection(saved))
    }

    route("/recipes") {
        get {
            val access = call.requireHousehold(database, web)
            val recipes = database.query {
                Recipes.selectAll().where { Recipes.householdId eq access.householdId }
                    .orderBy(Recipes.name to SortOrder.ASC, Recipes.id to SortOrder.ASC)
                    .map { RecipeSummary(it[Recipes.id], it[Recipes.name], it[Recipes.basePortions]) }
            }
            call.respond(recipes)
        }

        get("/{id}") {
            val access = call.requireHousehold(database, web)
            val id = call.resourceId()
            val detail = database.query {
                // Keep the header and ordered rows on the same snapshot during a concurrent edit.
                exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
                recipeDetail(access.householdId, id)
            }
            call.respond(detail)
        }

        post {
            val access = call.requireHousehold(database, web, write = true)
            val draft = call.receive<RecipeDraft>().validated()
            val detail = database.query {
                val id = Recipes.insert {
                    it[householdId] = access.householdId
                    it[name] = draft.name
                    it[basePortions] = draft.basePortions
                }[Recipes.id]
                writeRecipe(access.householdId, id, draft)
            }
            call.respond(HttpStatusCode.Created, detail)
        }

        put("/{id}") {
            val access = call.requireHousehold(database, web, write = true)
            val id = call.resourceId()
            val body = call.receive<RecipeDraft>()
            val version = body.version?.takeIf { it > 0 } ?: invalid("A recipe version is required.")
            val draft = body.validated()
            val detail = database.query {
                val scope = recipeScope(access.householdId, id)
                val updated = Recipes.update({ scope and (Recipes.version eq version) }) {
                    it[name] = draft.name
                    it[basePortions] = draft.basePortions
                    it[Recipes.version] = version + 1
                }
                if (updated == 0) {
                    if (Recipes.select(Recipes.id).where { scope }.empty()) missing("Recipe")
                    throw ApiError(HttpStatusCode.Conflict, "This recipe changed on another device. Reopen it to load the latest version.")
                }
                writeRecipe(access.householdId, id, draft)
            }
            call.respond(detail)
        }
    }
}
