FROM eclipse-temurin:17-jdk AS build
WORKDIR /source
COPY backend/ .
RUN ./gradlew --no-daemon installDist

FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /source/build/install/nutrition-scheduler/ ./
USER 10001:10001
EXPOSE 8081
ENTRYPOINT ["/app/bin/nutrition-scheduler"]
